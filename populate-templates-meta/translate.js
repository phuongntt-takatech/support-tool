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
import { buildContext, layersFor } from './lib/translate/context.js'
import { applyCorrections, parseCorrections } from './lib/translate/corrections.js'
import { applyDecor, surelyContent, undecided } from './lib/translate/decor.js'
import { buildWorkbook, exportRows } from './lib/translate/export.js'
import { connectFirebase, readPublished, readTree, TRANSLATIONS_PATH } from './lib/translate/firebase.js'
import { evaluateTrials } from './lib/translate/evaluate.js'
import { loadFontSupport } from './lib/translate/fonts.js'
import { LANGUAGE_CODES } from './lib/translate/languages.js'
import { renderListConsole, renderListCsv } from './lib/translate/list.js'
import { assertSafeUpdates, mergePlans, planPublish, publishUpdates } from './lib/translate/publish.js'
import { readRequest, translateRequest, translateTogetherRequest } from './lib/translate/prompt.js'
import { hasWork, isUnfinished, planJobs, plannedRequests, runPlans, summarize } from './lib/translate/run.js'
import { compareData, findImages, writeCompare } from './lib/translate/report/compare.js'
import { exists, findFontFiles, imageFile, writeReport } from './lib/translate/report/write.js'
import { buildSample, describeTemplate, sampleGroup } from './lib/translate/sample.js'
import { addLayout, createStore, hasLayout, recheck } from './lib/translate/store.js'
import { downloadTemplate } from './lib/translate/template.js'
import { createRunLog, readRuns, readTrial, saveTrial, trialDir, trialSetup } from './lib/translate/trial.js'

const projectDir = dirname(fileURLToPath(import.meta.url))
const outputDir = join(projectDir, 'output', 'translate')
const DOWNLOADS = 6
const READ_NOTE_MS = 5000
const MOST_PROMPTS = 20
const sampleFile = join(outputDir, 'sample.json')
const rootOf = trial => (trial === undefined ? outputDir : trialDir(outputDir, trial))

const USAGE = `Usage:
  node translate.js list --collection "New Year"   list the text to translate and the text to keep (read-only)
  node translate.js run --collection "New Year"    translate what is still missing into 43 languages and save it as a draft
  node translate.js report                         build the review report (HTML) from the drafts
  node translate.js import <file>                  save the corrections downloaded from the report
  node translate.js publish --collection "New Year" add finished translations to Firebase debug (asks first)
  node translate.js export                         write the drafts to an Excel file

Trying models on a sample, apart from the main draft:
  node translate.js sample                         choose 20 difficult templates (read-only)
  node translate.js run --trial a --sample compare translate a part of the sample into the trial "a"
  node translate.js report --trial a               build the review report of one trial
  node translate.js import --trial a <file>        save the corrections of one trial
  node translate.js compare a b                    compare trials: text, quality, tokens and estimated cost

Options:
  --all                every category (list, run, publish)
  --template <zip>     only this template, can be repeated (run, publish, export)
  --limit <n>          at most n templates that still need work (run)
  --dry-run            show the plan and save the prompts, without calling Gemini (run)
                       or show what would be written, without writing (publish)
  --replace            also replace translations that are already on Firebase debug (publish)
  --complete           only templates that are finished in all 43 languages (publish)
  --retry-failed       try again what failed or was blocked last time (run)
  --started            only finish templates that already have a draft, without starting new ones (run)
  --redo               translate again from the start, replacing the draft (run)
  --discard-edits      with --redo: also replace text corrected by a person (run)
  --decor-only         only let AI read the posters (phrases, meaning, decoration), without translating (run)
  --trial <name>       keep everything in output/translate/trial/<name> (run, report, import)
  --sample <part>      compare (first 5), image (first 2), rest (the other 15) or all (run, with --trial)
  --model <name>       translation model of this trial (run, with --trial)
  --no-image           do not send the poster image (run, with --trial)
  --skip <zip>         replace this template in the sample, can be repeated (sample)
  --redo               choose the sample again from the start (sample)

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
  const { trial, sample: part, model, started = false } = options
  const decorOnly = options['decor-only'] ?? false
  const noImage = options['no-image'] ?? false
  if (trial === undefined && (part !== undefined || model !== undefined || noImage)) throw new Error('--sample, --model and --no-image only work together with --trial.')
  if (trial !== undefined && (options.collection || options.all)) throw new Error('With --trial choose --sample <part> or --template <zip>.')
  if (part !== undefined && only.length) throw new Error('Choose either --sample <part> or --template <zip>.')
  const root = rootOf(trial)
  const picked = part === undefined ? null : new Set(sampleGroup(await loadSample(), part).map(item => `${item.categoryKey}/${item.zip}`))
  if (discardEdits && !redo) throw new Error('--discard-edits only works together with --redo.')
  if (started && (redo || trial !== undefined)) throw new Error('--started does not work together with --redo or --trial.')
  if (options.collection && options.all) throw new Error('Choose either --collection <name> or --all.')
  if (!options.collection && !options.all && !only.length && !picked) throw new Error(trial === undefined ? 'Choose --collection <name>, --template <zip> or --all.' : 'Choose --sample <part> or --template <zip>.')
  const max = limit === undefined ? Infinity : Number(limit)
  if (!(max > 0) || (limit !== undefined && !Number.isInteger(max))) throw new Error('--limit must be a whole number of 1 or more.')

  await loadEnvFile(join(projectDir, '.env'))
  const config = trial === undefined && dryRun ? null : readTranslateConfig()
  const setup = trial === undefined ? null : trialSetup(await readTrial(root), { model, noImage }, config)

  const store = createStore(join(root, 'draft'))
  const unfinished = started ? new Set((await store.loadAll()).filter(isUnfinished).map(draft => `${draft.categoryKey}/${draft.zip}`)) : null

  const plans = await withCategories(options, async ({ db, bucket, categories }) => {
    const listed = categories.flatMap(({ key, title, zips }) => zips
      .filter(zip => (picked ? picked.has(`${key}/${zip}`) : !only.length || only.includes(zip)))
      .map(zip => ({ categoryKey: key, category: title, zip })))
    const jobs = unfinished ? listed.filter(job => unfinished.has(`${job.categoryKey}/${job.zip}`)) : listed
    const unknown = only.filter(zip => !listed.some(job => job.zip === zip))
    if (unknown.length) throw new Error(`Template not found in the debug tree: ${unknown.join(', ')}`)
    if (picked && jobs.length < picked.size) console.log(`${picked.size - jobs.length} template trong mẫu không còn trên debug. Chạy "sample --redo" để chọn lại.`)
    if (started) console.log(`Chỉ dịch nốt template đang dở, không làm template mới: ${jobs.length} template.`)
    if (!jobs.length) return []
    console.log(`Đang đọc ${max < jobs.length ? `tới khi đủ ${max} template cần làm` : `${jobs.length} template`} từ Firebase, chưa gọi Gemini...`)
    let noted = Date.now()
    const onRead = (done, count) => {
      if (Date.now() - noted < READ_NOTE_MS) return
      noted = Date.now()
      console.log(`  ... đã đọc ${done}/${count} template`)
    }
    const keys = [...new Set(jobs.map(job => job.categoryKey))]
    const published = trial === undefined && Object.fromEntries(await Promise.all(keys.map(async key => [key, await readPublished(db, key, LANGUAGE_CODES)])))
    return planJobs({
      jobs, store, redo, retryFailed, retryMissing: started, discardEdits, max, decorOnly, onRead,
      load: async job => {
        const template = await downloadTemplate(bucket, job.category, job.zip)
        return setup && !setup.image ? { ...template, preview: null, poster: template.preview } : template
      },
      publishedOf: (key, zipKey) => trial === undefined ? Object.fromEntries(LANGUAGE_CODES.map(language => [language, published[key][language][zipKey]])) : {},
    })
  })

  for (const status of Object.keys(STATUS)) {
    const matching = plans.filter(plan => plan.status === status)
    if (!matching.length || (status === 'translate' && max !== Infinity)) continue
    console.log(`${STATUS[status]}: ${matching.length} template`)
    if (status === 'changed') for (const plan of matching) console.log(`  ${plan.category}/${plan.zip}: ${plan.changed.join(', ')}`)
    if (status === 'edited') for (const plan of matching) console.log(`  ${plan.category}/${plan.zip}`)
    if (status === 'error') for (const plan of matching) console.error(`  ${plan.category}/${plan.zip}: ${plan.error}`)
  }
  if (plans.some(plan => plan.status === 'error')) process.exitCode = 1

  if (decorOnly) for (const plan of plans) Object.assign(plan, { targets: {}, review: 0 })
  const work = plans.filter(plan => hasWork(plan)).slice(0, max)
  const requests = plannedRequests(work)
  console.log(`Lần này: ${work.length} template, ${work.filter(plan => plan.asksAI).length} yêu cầu đọc hiểu poster, tối đa ${requests.length} yêu cầu dịch (ít hơn khi có câu dùng lại được), chưa tính gửi lại và kiểm tra chéo.`)
  if (!work.length) return

  if (dryRun && work.length > MOST_PROMPTS) {
    console.log(`Chưa gọi Gemini. Muốn xem nội dung sẽ gửi thì chọn tối đa ${MOST_PROMPTS} template (--template hoặc --limit).`)
    return
  }
  if (dryRun) {
    const folder = join(outputDir, 'prompt')
    await mkdir(folder, { recursive: true })
    for (const plan of work) {
      if (plan.asksAI) {
        const request = readRequest({ context: plan.context, poster: null, judge: undecided(plan.context, plan.draft).filter(id => !surelyContent(plan.context).has(id)) })
        await writeFile(join(folder, `${plan.draft.zipKey}.doc-hieu.txt`), `${request.systemInstruction}\n\n${JSON.stringify(JSON.parse(request.parts[0].text), null, 2)}\n`)
      }
    }
    for (const [index, group] of requests.entries()) {
      const posters = group.map(({ context, targets }) => ({ context, preview: null, targets }))
      const request = posters.length > 1 ? translateTogetherRequest(posters) : translateRequest(posters[0])
      const body = request.parts.map(part => JSON.stringify(JSON.parse(part.text), null, 2)).join('\n\n')
      await writeFile(join(folder, `${group[0].draft.zipKey}.dich-${index + 1}.txt`), `${request.systemInstruction}\n\n${body}\n`)
    }
    console.log(`Chưa gọi Gemini. Nội dung sẽ gửi: ${folder}`)
    return
  }

  const models = setup ? { ...config, models: [setup.model], reviewModels: [setup.reviewModel] } : config
  if (setup) await saveTrial(root, setup)
  console.log(`${setup ? `Bản thử "${trial}"${setup.image ? '' : ', không gửi ảnh'}. ` : ''}Model dịch: ${models.models.join(' → ')}.\nModel đọc hiểu và kiểm tra: ${models.reviewModels.join(' → ')}.`)
  const { stopped, missing, busy, waiting, notReached, reusedTexts, failures, stats, drafts } = await runPlans({
    plans: work, config: models, store, decorOnly,
    onUsage: await createRunLog(root, { models: models.models, reviewModels: models.reviewModels, templates: work.length }),
  })
  const total = summarize(drafts)
  console.log(`\nĐã dịch ${total.layers} chữ. Bị chặn: ${total.blocked}. Cảnh báo: ${total.warnings}. AI nghi có lỗi: ${total.suspicious}. Chưa kiểm tra chéo: ${total.unreviewed}. Đổi font: ${total.fonts}. Chữ trang trí giữ nguyên: ${total.decor}.`)
  if (reusedTexts) console.log(`Dùng lại ${reusedTexts} chữ đã dịch và kiểm tra ở poster khác cùng category, không tốn lượt dịch.`)
  if (total.phrases) console.log(`${total.phrases} cụm từ đọc liền bị AI nghi sai. Xem trong báo cáo, hoặc chạy lại lệnh này với --retry-failed để dịch lại các cụm đó.`)
  for (const [model, usage] of Object.entries(stats)) console.log(`${model}: ${usage.requests} yêu cầu, ${usage.promptTokens} token vào, ${usage.outputTokens + usage.thoughtsTokens} token ra${failures[model] ? `, ${failures[model]} lần Google quá tải hoặc không trả lời (có thể vẫn bị trừ lượt)` : ''}`)
  for (const draft of drafts) {
    for (const [language, message] of Object.entries(draft.failures)) console.error(`LỖI ${draft.category}/${draft.zip} ${language}: ${message}`)
  }
  if (missing.length) console.log(`Model không dùng được: ${missing.join(', ')}. Kiểm tra lại tên trong .env.`)
  const exhausted = stopped.filter(model => !missing.includes(model) && !busy.includes(model))
  if (busy.length) console.log(`Google quá tải hoặc không trả lời: ${busy.join(', ')}. Phần đã xong được lưu, chạy lại sau để làm tiếp.`)
  if (exhausted.length) console.log(`Hết lượt Gemini hôm nay: ${exhausted.join(', ')}. Phần đã xong được lưu, chạy lại lệnh này (bỏ --redo nếu có) để làm tiếp.`)
  if (waiting.length) console.log(`Không còn model nào để dịch, còn dở ${waiting.length} template:`)
  for (const { category, zip, languages } of waiting) console.log(`  ${category}/${zip}: thiếu ${languages.length} ngôn ngữ`)
  if (notReached) console.log(`Còn ${notReached} template chưa làm tới vì không còn model nào. Khi có lượt mới (thường khoảng 14–15h), chạy lại để làm tiếp.`)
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

async function runReport({ trial }) {
  const root = rootOf(trial)
  const store = createStore(join(root, 'draft'))
  const drafts = await store.loadAll()
  if (!drafts.length) throw new Error('No draft to report. Use "run" first.')
  const directory = join(root, 'report')
  await prepareReport({ directory, drafts, store })

  await loadEnvFile(join(projectDir, '.env'))
  const posterMakerDir = resolve(projectDir, process.env.POSTERMAKER_DIR || '../../PosterMaker')
  const { file, missingFonts } = await writeReport({ directory, drafts, trial: trial ?? null, fontPaths: await findFontFiles(posterMakerDir) })
  if (missingFonts.length) console.log(`Không tìm thấy ${missingFonts.length} file font trong ${posterMakerDir}, chữ đó được vẽ bằng font của máy.`)
  console.log(`${drafts.length} template. Mở báo cáo bằng trình duyệt: ${file}`)
}

/** Downloads the poster images a report still misses. */
async function prepareReport({ directory, drafts, store }) {
  const incomplete = []
  for (const draft of drafts) if (!hasLayout(draft) || !await exists(imageFile(directory, draft))) incomplete.push(draft)
  if (incomplete.length) {
    console.log(`Tải ảnh của ${incomplete.length} template...`)
    await mkdir(join(directory, 'images'), { recursive: true })
    await loadContexts(incomplete, async (draft, context, preview) => {
      if (preview) await writeFile(imageFile(directory, draft), preview)
      if (!hasLayout(draft)) {
        applyDecor(context, draft)
        addLayout(draft, context)
        recheck(draft, context)
        await store.save(draft)
      }
    })
  }
}

async function loadSample() {
  try {
    return JSON.parse(await readFile(sampleFile, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('No sample yet. Run "node translate.js sample" first.')
    throw error
  }
}

function printSample({ templates, population }) {
  templates.forEach(({ category, zip, layers, reasons }, index) => {
    const parts = [index < 5 && 'compare', index < 2 && 'image', index >= 5 && 'rest'].filter(Boolean).join(', ')
    console.log(`${String(index + 1).padStart(2)}. [${parts}] ${category}/${zip}: ${layers} layer, ${reasons.join(', ') || 'thường'}`)
  })
  console.log(`\nTrên debug: ${population.templates} template, ${population.withText} có chữ cần dịch, ${population.texts} chữ cho 43 ngôn ngữ.`)
  console.log(`Danh sách: ${sampleFile}`)
}

async function runSample({ skip = [], redo = false }) {
  const saved = redo ? null : await loadSample().catch(error => { if (error.message.startsWith('No sample')) return null; throw error })
  if (saved && !skip.length) return printSample(saved)
  const templates = await withCategories({}, async ({ bucket, categories }) => {
    const jobs = categories.flatMap(({ key, title, zips }) => zips.map(zip => ({ categoryKey: key, category: title, zip })))
    const unknown = skip.filter(zip => !jobs.some(job => job.zip === zip))
    if (unknown.length) throw new Error(`Template not found in the debug tree: ${unknown.join(', ')}`)
    console.log(`Đọc ${jobs.length} template trên debug...`)
    const limit = pLimit(DOWNLOADS)
    const results = await Promise.all(jobs.map(job => limit(async () => {
      try {
        const { layers } = await downloadTemplate(bucket, job.category, job.zip)
        return describeTemplate({ ...job, context: buildContext({ category: job.category, zip: job.zip, layers: classifyLayers(layers) }) })
      } catch (error) {
        console.error(`LỖI ${job.category}/${job.zip}: ${error.message.split('\n')[0]}`)
        return null
      }
    })))
    return results.filter(Boolean)
  })
  const sample = buildSample(templates, { skip: [...new Set([...(saved?.skip ?? []), ...skip])] })
  await mkdir(outputDir, { recursive: true })
  await writeFile(sampleFile, JSON.stringify(sample, null, 2))
  printSample(sample)
}

async function runCompare(options, names) {
  if (new Set(names).size !== names.length) throw new Error('Each trial can be named only once.')
  const { population } = await loadSample()
  const trials = await Promise.all(names.map(async name => {
    const root = trialDir(outputDir, name)
    const setup = await readTrial(root)
    const drafts = setup ? await createStore(join(root, 'draft')).loadAll() : []
    if (!drafts.length) throw new Error(`Trial "${name}" has no translation yet.`)
    return { name, setup, drafts, runs: await readRuns(root) }
  }))
  await loadEnvFile(join(projectDir, '.env'))
  const { rpm } = readTranslateConfig()
  const evaluation = evaluateTrials(trials, { population, rpm, date: new Date().toISOString().slice(0, 10) })
  const directory = join(outputDir, 'compare')
  await prepareReport({ directory, drafts: trials[0].drafts, store: createStore(join(trialDir(outputDir, names[0]), 'draft')) })
  const data = compareData({ trials, evaluation, population, rpm, images: await findImages(directory, trials[0].drafts) })
  const file = await writeCompare({ directory, name: names.join('-vs-'), data })

  const share = value => (value === null ? 'chưa có' : `${(value * 100).toFixed(1)}%`)
  for (const { name, setup, quality, usage, verdicts, estimate } of evaluation.trials) {
    const cost = [estimate.translate?.cost, estimate.review?.cost]
    console.log(`\n${name}: ${setup.model}${setup.image ? '' : ', không gửi ảnh'}`)
    console.log(`  ${quality.templates} template, ${quality.texts} chữ chung. Bị chặn ${share(verdicts.blocked.value)}. Người sửa ${quality.checked.edited}/${quality.checked.texts} chữ đã soát.`)
    console.log(`  AI kiểm tra bắt được ${quality.checked.caught}/${quality.checked.judged} lỗi người đã sửa.`)
    console.log(`  Đã dùng ${usage.translate.requests} yêu cầu dịch, ${usage.review.requests} yêu cầu kiểm tra.`)
    console.log(`  Ước tính ${population.withText} template: ${cost.map((value, index) => `${value == null ? 'chưa có' : `${value.toFixed(0)} USD`} tiền ${index ? 'kiểm tra' : 'dịch'}`).join(', ')}.`)
  }
  if (!evaluation.pairs.size) console.log('\nCác bản thử này không có template và ngôn ngữ nào chung.')
  console.log(`\nMở trang so sánh bằng trình duyệt: ${file}`)
}

async function runImport(options, files) {
  const { trial } = options
  const root = rootOf(trial)
  const edits = new Map()
  for (const file of files) {
    let templates
    try {
      templates = parseCorrections(await readFile(file, 'utf8'), trial ?? null)
    } catch (error) {
      throw new Error(`${file}: ${error.message}`)
    }
    for (const item of templates) edits.set(`${item.categoryKey}/${item.zipKey}`, [...(edits.get(`${item.categoryKey}/${item.zipKey}`) ?? []), item])
  }
  const store = createStore(join(root, 'draft'))
  const drafts = (await store.loadAll()).filter(draft => edits.has(`${draft.categoryKey}/${draft.zipKey}`))
  const total = { applied: 0, unchanged: 0, checked: 0, decor: 0, rejected: 0 }
  const known = new Set(drafts.map(draft => `${draft.categoryKey}/${draft.zipKey}`))
  for (const key of [...edits.keys()].filter(item => !known.has(item))) {
    console.error(`Không có bản nháp: ${key}`)
    process.exitCode = 1
  }

  const fonts = await loadFontSupport()
  if (drafts.length) {
    await loadContexts(drafts, async (draft, context) => {
      for (const item of edits.get(`${draft.categoryKey}/${draft.zipKey}`)) {
        const { applied, unchanged, checked, decor, rejected } = applyCorrections({ draft, context, edits: item.edits, checked: item.checked, decor: item.decor, fonts })
        total.applied += applied
        total.unchanged += unchanged
        total.checked += checked
        total.decor += decor
        total.rejected += rejected.length
        for (const { language, layer, reason } of rejected) console.error(`Không nhận ${draft.category}/${draft.zip} ${language} ${layer}: ${reason}`)
      }
      const untranslated = LANGUAGE_CODES.some(language => draft.languages[language] && layersFor(context, language).some(({ id }) => !draft.languages[language].layers[id]))
      if (untranslated) console.log(`Còn chữ chưa dịch: ${draft.category}/${draft.zip}. Chạy "run" cho template này.`)
      await store.save(draft)
    })
  }
  console.log(`Đã lưu ${total.applied} chữ sửa. Đã có sẵn: ${total.unchanged}. Đánh dấu soát: ${total.checked} ngôn ngữ. Đổi trang trí/nội dung: ${total.decor} chữ. Không nhận: ${total.rejected}.`)
  if (total.applied || total.checked || total.decor) console.log(`Chạy "node translate.js report${trial ? ` --trial ${trial}` : ''}" để xem báo cáo mới.`)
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
  const { template: only = [], replace = false, complete = false, 'dry-run': dryRun = false } = options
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
          draft, context, fonts, replace, complete,
          published: Object.fromEntries(LANGUAGE_CODES.map(language => [language, published[draft.categoryKey][language][draft.zipKey]])),
        })
      } catch (error) {
        plan = { ...mergePlans([]), blocked: [{ language: null, reason: error.message.split('\n')[0] }] }
      }
      plan.blocked = plan.blocked.map(item => ({ ...item, label }))
      plan.held = plan.held.map(reason => ({ label, reason }))
      if (plan.held.length) console.log(`${label}: để lại`)
      else console.log(`${label}: thêm ${Object.keys(plan.add).length}, thay ${Object.keys(plan.replace).length}, đã có ${plan.same.length + plan.existing.length}, không đẩy ${plan.blocked.length}`)
      return plan
    })))

    const plan = mergePlans(plans)
    const updates = { ...plan.add, ...plan.replace }
    assertSafeUpdates(updates, categories)
    const paths = Object.keys(updates)
    for (const { label, language, reason } of plan.blocked) console.log(`KHÔNG ĐẨY ${label} ${language ?? '(cả template)'}: ${reason}`)
    for (const { label, reason } of plan.held) console.log(`ĐỂ LẠI ${label}: ${reason}`)
    if (complete) console.log(`\nChỉ đẩy template đủ ${LANGUAGE_CODES.length} ngôn ngữ, để lại ${plan.held.length} template chưa đủ.`)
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
  run: { action: runTranslate, options: ['collection', 'all', 'template', 'limit', 'dry-run', 'retry-failed', 'started', 'redo', 'discard-edits', 'trial', 'sample', 'model', 'no-image', 'decor-only'] },
  report: { action: runReport, options: ['trial'] },
  import: { action: runImport, options: ['trial'], files: 'ban-sua.json' },
  sample: { action: runSample, options: ['skip', 'redo'] },
  compare: { action: runCompare, options: [], files: 'a b' },
  publish: { action: runPublish, options: ['collection', 'all', 'template', 'dry-run', 'replace', 'complete'] },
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
      started: { type: 'boolean' },
      redo: { type: 'boolean' },
      'discard-edits': { type: 'boolean' },
      replace: { type: 'boolean' },
      complete: { type: 'boolean' },
      trial: { type: 'string' },
      sample: { type: 'string' },
      model: { type: 'string' },
      'no-image': { type: 'boolean' },
      'decor-only': { type: 'boolean' },
      skip: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || !positionals.length) return console.log(USAGE)
  const [name, ...files] = positionals
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null
  if (!command || (files.length && !command.files)) throw new Error(`Unknown command: ${positionals.join(' ')}\n${USAGE}`)
  const unused = Object.keys(values).filter(option => !command.options.includes(option))
  if (unused.length) throw new Error(`--${unused[0]} does not apply to "${name}".`)
  if (command.files && !files.length) throw new Error(`"${name}" needs a name, for example: node translate.js ${name} ${command.files}`)
  return command.action(values, files)
}

try {
  await main()
} catch (error) {
  console.error(`Error: ${error.message}`)
  process.exitCode = 1
}
