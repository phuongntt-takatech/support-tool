#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import pLimit from 'p-limit'
import { loadEnvFile } from './lib/env.js'
import { listCategories } from './lib/tree.js'
import { classifyLayers } from './lib/translate/classify.js'
import { readTranslateConfig } from './lib/translate/config.js'
import { buildContext } from './lib/translate/context.js'
import { applyCorrections, parseCorrections } from './lib/translate/corrections.js'
import { buildWorkbook, exportRows } from './lib/translate/export.js'
import { connectFirebase, readPublished, readTree, TRANSLATIONS_PATH } from './lib/translate/firebase.js'
import { loadFontSupport } from './lib/translate/fonts.js'
import { LANGUAGE_CODES } from './lib/translate/languages.js'
import { renderListConsole, renderListCsv } from './lib/translate/list.js'
import { assertSafeUpdates, mergePlans, planPublish, publishUpdates } from './lib/translate/publish.js'
import { translateRequest } from './lib/translate/prompt.js'
import { planJobs, runPlans, summarize } from './lib/translate/run.js'
import { exists, findFontFiles, imageFile, writeReport } from './lib/translate/report/write.js'
import { addLayout, createStore, hasLayout } from './lib/translate/store.js'
import { groupTargets } from './lib/translate/translate.js'
import { downloadTemplate } from './lib/translate/template.js'

const projectDir = dirname(fileURLToPath(import.meta.url))
const outputDir = join(projectDir, 'output', 'translate')
const DOWNLOADS = 6

const USAGE = `Usage:
  node translate.js list --collection "New Year"   list the text to translate and the text to keep (read-only)
  node translate.js run --collection "New Year"    translate what is still missing into 43 languages and save it as a draft
  node translate.js report                         build the review report (HTML) from the drafts
  node translate.js import <file>                  save the corrections downloaded from the report
  node translate.js publish --collection "New Year" add finished translations to Firebase debug (asks first)
  node translate.js export                         write the drafts to an Excel file

Options:
  --all                every category (list, run, publish)
  --template <zip>     only this template, can be repeated (run, publish, export)
  --limit <n>          at most n templates that still need work (run)
  --dry-run            show the plan and save the prompts, without calling Gemini (run)
                       or show what would be written, without writing (publish)
  --replace            also replace translations that are already on Firebase debug (publish)
  --retry-failed       try again what failed or was blocked last time (run)
  --redo               translate again from the start, replacing the draft (run)
  --discard-edits      with --redo: also replace text corrected by a person (run)

Only "publish" writes to Firebase, and only below poster-maker/debug-template-translations.`

async function runList({ collection, all }) {
  if (Boolean(collection) === Boolean(all)) throw new Error('Choose either --collection <name> or --all.')
  await withCategories({ collection }, async ({ bucket, categories }) => {
    const limit = pLimit(DOWNLOADS)
    const jobs = categories.flatMap(({ title, zips }) => zips.map(zip => ({ category: title, zip })))
    console.log(`Đọc ${jobs.length} template trong ${categories.length} category...`)
    const failures = []
    const results = await Promise.all(jobs.map(job => limit(async () => {
      try {
        const { layers } = await downloadTemplate(bucket, job.category, job.zip)
        return { ...job, layers: classifyLayers(layers) }
      } catch (error) {
        failures.push({ ...job, error: error.message })
        return null
      }
    })))
    const templates = results.filter(Boolean)

    const file = join(outputDir, 'list', `${all ? 'all' : categories[0].key}.csv`)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, renderListCsv(templates))
    console.log(renderListConsole(templates))
    console.log(`\nCSV: ${file}`)
    for (const failure of failures) console.error(`LỖI ${failure.category}/${failure.zip}: ${failure.error}`)
    if (failures.length) process.exitCode = 1
  })
}

async function withCategories({ collection, all }, action) {
  await loadEnvFile(join(projectDir, '.env'))
  const { db, bucket, close } = await connectFirebase(projectDir)
  try {
    const categories = listCategories(await readTree(db), { only: collection })
    if (!categories.length) throw new Error(`No category matches "${collection}" in the debug tree.`)
    return await action({ db, bucket, categories })
  } finally {
    await close()
  }
}

const STATUS = {
  translate: 'Cần dịch', done: 'Đã đủ, bỏ qua', failed: 'Lần trước lỗi, bỏ qua (dùng --retry-failed)', 'no-text': 'Không có chữ cần dịch',
  edited: 'Có chữ người đã sửa, chưa dịch lại (thêm --discard-edits nếu muốn bỏ chữ đã sửa)',
  changed: 'Chữ gốc đã đổi, chưa dịch lại (dùng --redo)', error: 'Không đọc được',
}

async function runTranslate(options) {
  const { template: only = [], limit, redo = false, 'retry-failed': retryFailed = false, 'dry-run': dryRun = false, 'discard-edits': discardEdits = false } = options
  if (discardEdits && !redo) throw new Error('--discard-edits only works together with --redo.')
  if (options.collection && options.all) throw new Error('Choose either --collection <name> or --all.')
  if (!options.collection && !options.all && !only.length) throw new Error('Choose --collection <name>, --template <zip> or --all.')
  const max = limit === undefined ? Infinity : Number(limit)
  if (!(max > 0) || (limit !== undefined && !Number.isInteger(max))) throw new Error('--limit must be a whole number of 1 or more.')

  const plans = await withCategories(options, async ({ db, bucket, categories }) => {
    const jobs = categories.flatMap(({ key, title, zips }) => zips
      .filter(zip => !only.length || only.includes(zip))
      .map(zip => ({ categoryKey: key, category: title, zip })))
    const unknown = only.filter(zip => !jobs.some(job => job.zip === zip))
    if (unknown.length) throw new Error(`Template not found in the debug tree: ${unknown.join(', ')}`)
    const keys = [...new Set(jobs.map(job => job.categoryKey))]
    const published = Object.fromEntries(await Promise.all(keys.map(async key => [key, await readPublished(db, key, LANGUAGE_CODES)])))
    return planJobs({
      jobs, store: createStore(join(outputDir, 'draft')), redo, retryFailed, discardEdits,
      load: job => downloadTemplate(bucket, job.category, job.zip),
      publishedOf: (key, zipKey) => Object.fromEntries(LANGUAGE_CODES.map(language => [language, published[key][language][zipKey]])),
    })
  })

  for (const status of Object.keys(STATUS)) {
    const matching = plans.filter(plan => plan.status === status)
    if (!matching.length) continue
    console.log(`${STATUS[status]}: ${matching.length} template`)
    if (status === 'changed') for (const plan of matching) console.log(`  ${plan.category}/${plan.zip}: ${plan.changed.join(', ')}`)
    if (status === 'edited') for (const plan of matching) console.log(`  ${plan.category}/${plan.zip}`)
    if (status === 'error') for (const plan of matching) console.error(`  ${plan.category}/${plan.zip}: ${plan.error}`)
  }
  if (plans.some(plan => plan.status === 'error')) process.exitCode = 1

  const work = plans.filter(plan => Object.keys(plan.targets).length || plan.review).slice(0, max)
  const requests = work.reduce((sum, plan) => sum + groupTargets(plan.targets).length, 0)
  console.log(`Lần này: ${work.length} template, ${requests} yêu cầu dịch, chưa tính gửi lại và kiểm tra chéo.`)
  if (!work.length) return

  if (dryRun) {
    const folder = join(outputDir, 'prompt')
    await mkdir(folder, { recursive: true })
    for (const plan of work) {
      for (const [index, group] of groupTargets(plan.targets).entries()) {
        const request = translateRequest({ context: plan.context, preview: null, targets: group })
        const body = JSON.stringify(JSON.parse(request.parts[0].text), null, 2)
        await writeFile(join(folder, `${plan.draft.zipKey}.${index + 1}.txt`), `${request.systemInstruction}\n\n${body}\n`)
      }
    }
    console.log(`Chưa gọi Gemini. Nội dung sẽ gửi: ${folder}`)
    return
  }

  const config = readTranslateConfig()
  console.log(`Model dịch: ${config.model}. Model kiểm tra chéo: ${config.reviewModel}.`)
  const { stopped, stats, drafts } = await runPlans({ plans: work, config, store: createStore(join(outputDir, 'draft')) })
  const total = summarize(drafts)
  console.log(`\nĐã dịch ${total.layers} chữ. Bị chặn: ${total.blocked}. Cảnh báo: ${total.warnings}. AI nghi có lỗi: ${total.suspicious}. Chưa kiểm tra chéo: ${total.unreviewed}. Đổi font: ${total.fonts}.`)
  for (const [model, usage] of Object.entries(stats)) console.log(`${model}: ${usage.requests} yêu cầu, ${usage.promptTokens} token vào, ${usage.outputTokens + usage.thoughtsTokens} token ra`)
  for (const draft of drafts) {
    for (const [language, message] of Object.entries(draft.failures)) console.error(`LỖI ${draft.category}/${draft.zip} ${language}: ${message}`)
  }
  if (stopped.length) console.log(`Hết lượt Gemini hôm nay: ${stopped.join(', ')}. Phần đã xong được lưu, chạy lại đúng lệnh này để làm tiếp.`)
  if (total.failedLanguages) process.exitCode = 1
}

async function runExport({ template: only = [] }) {
  const drafts = (await createStore(join(outputDir, 'draft')).loadAll()).filter(draft => !only.length || only.includes(draft.zip))
  if (!drafts.length) throw new Error('No draft to export. Use "run" first.')
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  const file = join(outputDir, 'export', `translations-${stamp}.xlsx`)
  await mkdir(dirname(file), { recursive: true })
  const rows = exportRows(drafts)
  await writeFile(file, buildWorkbook(rows))
  console.log(`${drafts.length} template, ${rows.length} dòng: ${file}`)
}

async function loadContexts(drafts, action) {
  const limit = pLimit(DOWNLOADS)
  await loadEnvFile(join(projectDir, '.env'))
  const { bucket, close } = await connectFirebase(projectDir)
  try {
    await Promise.all(drafts.map(draft => limit(async () => {
      try {
        const { layers, preview } = await downloadTemplate(bucket, draft.category, draft.zip)
        await action(draft, buildContext({ category: draft.category, zip: draft.zip, layers: classifyLayers(layers) }), preview)
      } catch (error) {
        console.error(`LỖI ${draft.category}/${draft.zip}: ${error.message.split('\n')[0]}`)
        process.exitCode = 1
      }
    })))
  } finally {
    await close()
  }
}

async function runReport() {
  const store = createStore(join(outputDir, 'draft'))
  const drafts = await store.loadAll()
  if (!drafts.length) throw new Error('No draft to report. Use "run" first.')
  const directory = join(outputDir, 'report')

  const incomplete = []
  for (const draft of drafts) if (!hasLayout(draft) || !await exists(imageFile(directory, draft))) incomplete.push(draft)
  if (incomplete.length) {
    console.log(`Tải ảnh của ${incomplete.length} template...`)
    await mkdir(join(directory, 'images'), { recursive: true })
    await loadContexts(incomplete, async (draft, context, preview) => {
      if (preview) await writeFile(imageFile(directory, draft), preview)
      if (!hasLayout(draft)) {
        addLayout(draft, context)
        await store.save(draft)
      }
    })
  }

  await loadEnvFile(join(projectDir, '.env'))
  const posterMakerDir = resolve(projectDir, process.env.POSTERMAKER_DIR || '../../PosterMaker')
  const { file, missingFonts } = await writeReport({ directory, drafts, fontPaths: await findFontFiles(posterMakerDir) })
  if (missingFonts.length) console.log(`Không tìm thấy ${missingFonts.length} file font trong ${posterMakerDir}, chữ đó được vẽ bằng font của máy.`)
  console.log(`${drafts.length} template. Mở báo cáo bằng trình duyệt: ${file}`)
}

async function runImport(options, files) {
  const edits = new Map()
  for (const file of files) {
    let templates
    try {
      templates = parseCorrections(await readFile(file, 'utf8'))
    } catch (error) {
      throw new Error(`${file}: ${error.message}`)
    }
    for (const item of templates) edits.set(`${item.categoryKey}/${item.zipKey}`, [...(edits.get(`${item.categoryKey}/${item.zipKey}`) ?? []), item.edits])
  }
  const store = createStore(join(outputDir, 'draft'))
  const drafts = (await store.loadAll()).filter(draft => edits.has(`${draft.categoryKey}/${draft.zipKey}`))
  const total = { applied: 0, unchanged: 0, rejected: 0 }
  const known = new Set(drafts.map(draft => `${draft.categoryKey}/${draft.zipKey}`))
  for (const key of [...edits.keys()].filter(item => !known.has(item))) {
    console.error(`Không có bản nháp: ${key}`)
    process.exitCode = 1
  }

  const fonts = await loadFontSupport()
  if (drafts.length) {
    await loadContexts(drafts, async (draft, context) => {
      for (const item of edits.get(`${draft.categoryKey}/${draft.zipKey}`)) {
        const { applied, unchanged, rejected } = applyCorrections({ draft, context, edits: item, fonts })
        total.applied += applied
        total.unchanged += unchanged
        total.rejected += rejected.length
        for (const { language, layer, reason } of rejected) console.error(`Không nhận ${draft.category}/${draft.zip} ${language} ${layer}: ${reason}`)
      }
      await store.save(draft)
    })
  }
  console.log(`Đã lưu ${total.applied} chữ sửa. Đã có sẵn: ${total.unchanged}. Không nhận: ${total.rejected}.`)
  if (total.applied) console.log('Chạy "node translate.js report" để xem báo cáo mới.')
  if (total.rejected) process.exitCode = 1
}

async function confirmPublish() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Publishing needs a terminal to confirm. Use --dry-run to preview.')
  const { createInterface } = await import('node:readline/promises')
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await terminal.question('\nGõ PUBLISH DEBUG để ghi, gõ khác là huỷ: ')).trim() === 'PUBLISH DEBUG'
  } finally {
    terminal.close()
  }
}

async function runPublish(options) {
  const { template: only = [], replace = false, 'dry-run': dryRun = false } = options
  if (options.collection && options.all) throw new Error('Choose either --collection <name> or --all.')
  if (!options.collection && !options.all && !only.length) throw new Error('Choose --collection <name>, --template <zip> or --all.')
  const drafts = await createStore(join(outputDir, 'draft')).loadAll()
  const fonts = await loadFontSupport()

  await withCategories(options, async ({ db, bucket, categories }) => {
    const selected = drafts.filter(draft => (options.all || only.length || categories.some(category => category.key === draft.categoryKey))
      && (!options.collection || categories.some(category => category.key === draft.categoryKey))
      && (!only.length || only.includes(draft.zip)))
    if (!selected.length) throw new Error('No draft matches. Use "run" first.')

    const readCategories = async keys => Object.fromEntries(await Promise.all([...new Set(keys)].map(async key => [key, await readPublished(db, key, LANGUAGE_CODES)])))
    const read = async paths => {
      const values = await readCategories(paths.map(path => path.split('/')[1]))
      return Object.fromEntries(paths.map(path => {
        const [language, categoryKey, zipKey] = path.split('/')
        return [path, values[categoryKey][language][zipKey] ?? null]
      }))
    }

    const published = await readCategories(selected.map(draft => draft.categoryKey))
    const limit = pLimit(DOWNLOADS)
    const plans = await Promise.all(selected.map(draft => limit(async () => {
      const label = `${draft.category}/${draft.zip}`
      const category = categories.find(item => item.key === draft.categoryKey)
      let plan
      try {
        if (!category?.zips.includes(draft.zip)) throw new Error('template không còn trên debug')
        const { layers } = await downloadTemplate(bucket, category.title, draft.zip)
        const context = buildContext({ category: draft.category, zip: draft.zip, layers: classifyLayers(layers) })
        plan = planPublish({
          draft, context, fonts, replace,
          published: Object.fromEntries(LANGUAGE_CODES.map(language => [language, published[draft.categoryKey][language][draft.zipKey]])),
        })
      } catch (error) {
        plan = { ...mergePlans([]), blocked: [{ language: null, reason: error.message.split('\n')[0] }] }
      }
      plan.blocked = plan.blocked.map(item => ({ ...item, label }))
      console.log(`${label}: thêm ${Object.keys(plan.add).length}, thay ${Object.keys(plan.replace).length}, đã có ${plan.same.length + plan.existing.length}, không đẩy ${plan.blocked.length}`)
      return plan
    })))

    const plan = mergePlans(plans)
    const updates = { ...plan.add, ...plan.replace }
    assertSafeUpdates(updates, categories)
    const paths = Object.keys(updates)
    for (const { label, language, reason } of plan.blocked) console.log(`KHÔNG ĐẨY ${label} ${language ?? '(cả template)'}: ${reason}`)
    console.log(`\nThêm mới: ${Object.keys(plan.add).length}. Thay bản cũ: ${Object.keys(plan.replace).length}. Giống hệt, bỏ qua: ${plan.same.length}. Đã có bản khác, giữ nguyên: ${plan.existing.length}. Không đẩy: ${plan.blocked.length}.`)
    if (plan.existing.length) console.log('Muốn thay các bản đã có thì thêm --replace.')
    if (plan.warnings || plan.suspicious || plan.unreviewed) console.log(`Trong phần sẽ đẩy: ${plan.warnings} chữ có cảnh báo, ${plan.suspicious} chữ AI nghi có lỗi, ${plan.unreviewed} chữ chưa kiểm tra chéo.`)
    if (!paths.length) return console.log('Không có gì để đẩy.')

    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
    const folder = join(outputDir, 'publish')
    await mkdir(folder, { recursive: true })
    const listFile = join(folder, `paths-${stamp}.txt`)
    await writeFile(listFile, `${paths.map(path => `${path in plan.add ? 'THÊM' : 'THAY'} ${TRANSLATIONS_PATH}/${path}`).join('\n')}\n`)
    console.log(`\nNơi ghi: Realtime Database của ${new URL(process.env.FIREBASE_DB_URL).hostname}`)
    for (const path of paths.slice(0, 5)) console.log(`  ${TRANSLATIONS_PATH}/${path}`)
    if (paths.length > 5) console.log(`  ... và ${paths.length - 5} đường dẫn nữa`)
    console.log(`Danh sách đầy đủ: ${listFile}`)
    if (dryRun) return console.log('Chỉ xem trước, chưa ghi gì.')
    if (!await confirmPublish()) return console.log('Đã huỷ, chưa ghi gì.')

    const before = Object.fromEntries(paths.map(path => {
      const [language, categoryKey, zipKey] = path.split('/')
      return [path, published[categoryKey][language][zipKey] ?? null]
    }))
    const { written } = await publishUpdates({
      db, plan, categories, before, read,
      backup: async record => {
        const file = join(folder, `backup-${stamp}.json`)
        await writeFile(file, JSON.stringify(record, null, 2))
        console.log(`Đã lưu dữ liệu trước khi ghi: ${file}`)
      },
    })
    console.log(`Đã ghi ${written} mục lên DEBUG và đọc lại đúng.`)
  })
}

const COMMANDS = {
  list: { action: runList, options: ['collection', 'all'] },
  run: { action: runTranslate, options: ['collection', 'all', 'template', 'limit', 'dry-run', 'retry-failed', 'redo', 'discard-edits'] },
  report: { action: runReport, options: [] },
  import: { action: runImport, options: [], files: true },
  publish: { action: runPublish, options: ['collection', 'all', 'template', 'dry-run', 'replace'] },
  export: { action: runExport, options: ['template'] },
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      collection: { type: 'string' },
      all: { type: 'boolean' },
      template: { type: 'string', multiple: true },
      limit: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'retry-failed': { type: 'boolean' },
      redo: { type: 'boolean' },
      'discard-edits': { type: 'boolean' },
      replace: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || !positionals.length) return console.log(USAGE)
  const [name, ...files] = positionals
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null
  if (!command || (files.length && !command.files)) throw new Error(`Unknown command: ${positionals.join(' ')}\n${USAGE}`)
  const unused = Object.keys(values).filter(option => !command.options.includes(option))
  if (unused.length) throw new Error(`--${unused[0]} does not apply to "${name}".`)
  if (command.files && !files.length) throw new Error(`"${name}" needs a file, for example: node translate.js ${name} ban-sua.json`)
  return command.action(values, files)
}

try {
  await main()
} catch (error) {
  console.error(`Error: ${error.message}`)
  process.exitCode = 1
}
