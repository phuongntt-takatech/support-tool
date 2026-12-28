#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import pLimit from 'p-limit'
import { loadEnvFile } from './lib/env.js'
import { listCategories } from './lib/tree.js'
import { classifyLayers } from './lib/translate/classify.js'
import { readTranslateConfig } from './lib/translate/config.js'
import { buildWorkbook, exportRows } from './lib/translate/export.js'
import { connectFirebase, readPublished, readTree } from './lib/translate/firebase.js'
import { LANGUAGE_CODES } from './lib/translate/languages.js'
import { renderListConsole, renderListCsv } from './lib/translate/list.js'
import { translateRequest } from './lib/translate/prompt.js'
import { planJobs, runPlans, summarize } from './lib/translate/run.js'
import { createStore } from './lib/translate/store.js'
import { groupTargets } from './lib/translate/translate.js'
import { downloadTemplate } from './lib/translate/template.js'

const projectDir = dirname(fileURLToPath(import.meta.url))
const outputDir = join(projectDir, 'output', 'translate')
const DOWNLOADS = 6

const USAGE = `Usage:
  node translate.js list --collection "New Year"   list the text to translate and the text to keep (read-only)
  node translate.js run --collection "New Year"    translate what is still missing into 43 languages and save it as a draft
  node translate.js export                         write the drafts to an Excel file

Options:
  --all                every category (list, run)
  --template <zip>     only this template, can be repeated (run, export)
  --limit <n>          at most n templates that still need work (run)
  --dry-run            show the plan and save the prompts, without calling Gemini (run)
  --retry-failed       try again what failed or was blocked last time (run)
  --redo               translate again from the start, replacing the draft (run)

Reads Firebase debug only and never writes to it. Results go to output/translate/.`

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
  changed: 'Chữ gốc đã đổi, chưa dịch lại (dùng --redo)', error: 'Không đọc được',
}

async function runTranslate(options) {
  const { template: only = [], limit, redo = false, 'retry-failed': retryFailed = false, 'dry-run': dryRun = false } = options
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
      jobs, store: createStore(join(outputDir, 'draft')), redo, retryFailed,
      load: job => downloadTemplate(bucket, job.category, job.zip),
      publishedOf: (key, zipKey) => Object.fromEntries(LANGUAGE_CODES.map(language => [language, published[key][language][zipKey]])),
    })
  })

  for (const status of Object.keys(STATUS)) {
    const matching = plans.filter(plan => plan.status === status)
    if (!matching.length) continue
    console.log(`${STATUS[status]}: ${matching.length} template`)
    if (status === 'changed') for (const plan of matching) console.log(`  ${plan.category}/${plan.zip}: ${plan.changed.join(', ')}`)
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

const COMMANDS = {
  list: { action: runList, options: ['collection', 'all'] },
  run: { action: runTranslate, options: ['collection', 'all', 'template', 'limit', 'dry-run', 'retry-failed', 'redo'] },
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
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || !positionals.length) return console.log(USAGE)
  const command = positionals.length === 1 && Object.hasOwn(COMMANDS, positionals[0]) ? COMMANDS[positionals[0]] : null
  if (!command) throw new Error(`Unknown command: ${positionals.join(' ')}\n${USAGE}`)
  const unused = Object.keys(values).filter(name => !command.options.includes(name))
  if (unused.length) throw new Error(`--${unused[0]} does not apply to "${positionals[0]}".`)
  return command.action(values)
}

try {
  await main()
} catch (error) {
  console.error(`Error: ${error.message}`)
  process.exitCode = 1
}
