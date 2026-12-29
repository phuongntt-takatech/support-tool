import pLimit from 'p-limit'
import { createGemini, QuotaExhaustedError } from '../gemini.js'
import { encodeKey } from '../keys.js'
import { createProgress } from '../progress.js'
import { classifyLayers } from './classify.js'
import { buildContext } from './context.js'
import { doubtedPhrases, isDoubted, isUnchecked } from './brief.js'
import { applyDecor, needsReading, readPoster, undecided } from './decor.js'
import { loadFontSupport } from './fonts.js'
import { addLayout, newDraft, planTemplate, recheck } from './store.js'
import { createModelPool, modelsOf, translatorsOf } from './models.js'
import { pendingReview, reviewTemplate, translateTemplate } from './translate.js'

const TEMPLATES_AT_ONCE = 4
const DOWNLOADS = 6

/** Reads the templates and decides what each one needs. jobs: [{ categoryKey, category, zip }] */
export const hasWork = (plan, decorOnly = false) => Boolean(plan.decor || (!decorOnly && (Object.keys(plan.targets).length || plan.review)))

/** Reads the templates in order and stops as soon as `max` of them need work. */
export async function planJobs({ jobs, load, store, publishedOf, redo, retryFailed, discardEdits, max = Infinity, decorOnly = false, onRead = () => {} }) {
  const limit = pLimit(DOWNLOADS)
  let found = 0
  let read = 0
  const plans = await Promise.all(jobs.map(job => limit(async () => {
    if (found >= max) return null
    const plan = await planJob(job)
    if (hasWork(plan, decorOnly)) found++
    onRead(++read, jobs.length)
    return plan
  })))
  return plans.filter(Boolean)

  async function planJob(job) {
    try {
      const zipKey = encodeKey(job.zip)
      const { layers, preview, poster = preview } = await load(job)
      const context = buildContext({ category: job.category, zip: job.zip, layers: classifyLayers(layers) })
      const saved = await store.load(job.categoryKey, zipKey)
      const chosen = Object.fromEntries(Object.entries(saved?.decor ?? {}).filter(([, item]) => item.by === 'person' && !discardEdits))
      applyDecor(context, redo ? { decor: chosen } : saved)
      if (saved && !redo) {
        addLayout(saved, context)
        recheck(saved, context)
      }
      const plan = planTemplate({ context, draft: saved, published: publishedOf(job.categoryKey, zipKey), redo, retryFailed, discardEdits })
      const draft = saved && (!redo || plan.status === 'edited') ? saved : newDraft({ categoryKey: job.categoryKey, zipKey, context })
      if (draft !== saved) {
        draft.decor = chosen
      }
      const open = !['changed', 'edited', 'no-text'].includes(plan.status)
      const decor = open && (undecided(context, draft).length > 0 || needsReading(context, draft))
      const review = ['changed', 'edited'].includes(plan.status) ? 0 : Object.keys(pendingReview(draft)).length
      return { ...job, ...plan, context, preview, poster, draft, review, decor, asksAI: decor && needsReading(context, draft) }
    } catch (error) {
      return { ...job, status: 'error', error: error.message.split('\n')[0], targets: {}, changed: [], failed: [], review: 0 }
    }
  }
}

export async function runPlans({ plans, config, store, decorOnly = false, log = console.log, onUsage = async () => {}, clock = Date.now, sleep, geminiFactory = createGemini }) {
  const work = plans.filter(plan => Object.keys(plan.targets).length || plan.review || plan.decor)
  const progress = createProgress({ total: work.length, log })
  const onEvent = event => {
    if (event.type !== 'retry') return
    const reason = event.reason === 'transient' ? (event.status ? `Google báo lỗi ${event.status}` : 'lỗi mạng') : event.reason
    progress.retry({ ...event, reason })
  }
  const pool = createModelPool({ config, geminiFactory, onEvent, log, clock, sleep })
  const fonts = await loadFontSupport()
  const limit = pLimit(TEMPLATES_AT_ONCE)
  const waiting = []
  let notReached = 0
  const startedAt = clock()
  let resentTexts = 0
  const reportUsage = () => onUsage({ durationMs: clock() - startedAt, resentTexts, translate: pool.usage('translate'), review: pool.usage('review') })

  /** Runs one step, moving to the next review model as long as there is one. False when all are out of quota. */
  async function withReviewer(draft, step) {
    for (;;) {
      const reviewer = await pool.pick('review', { except: translatorsOf(draft).map(item => item.model) })
      if (!reviewer) return false
      try {
        await step(reviewer.gemini)
        return true
      } catch (error) {
        if (!(error instanceof QuotaExhaustedError)) throw error
      }
    }
  }

  /** What the next model has to do: a language is never left with the wording of two models. */
  async function nextStep(draft, left) {
    const main = translatorsOf(draft).map(item => item.model)
    const steps = new Map()
    for (const [language, ids] of Object.entries(left)) {
      const entry = draft.languages[language]
      const own = modelsOf(entry, ids)
      const translator = await pool.pick('translate', { prefer: [...own, ...main] })
      if (!translator) return null
      const all = own.some(model => model !== translator.model)
        ? [...new Set([...ids, ...Object.keys(entry.layers).filter(id => !entry.layers[id].edited)])] : ids
      if (!steps.has(translator.model)) steps.set(translator.model, { translator, targets: {} })
      steps.get(translator.model).targets[language] = all
    }
    return [...steps.values()][0]
  }

  async function translate({ context, preview, draft, targets, plan }) {
    const left = { ...targets }
    while (Object.keys(left).length) {
      const step = await nextStep(draft, left)
      if (!step) {
        waiting.push({ category: plan.category, zip: plan.zip, languages: Object.keys(left) })
        return false
      }
      const onDone = languages => { for (const language of languages) delete left[language] }
      try {
        resentTexts += (await translateTemplate({ context, preview, targets: step.targets, draft, gemini: step.translator.gemini, fonts, save: store.save, onDone })).resentTexts
      } catch (error) {
        if (!(error instanceof QuotaExhaustedError)) throw error
      }
    }
    return true
  }

  progress.begin()
  try {
    await Promise.all(work.map(plan => limit(async () => {
      const translates = !decorOnly && Object.keys(plan.targets).length > 0
      if ((plan.asksAI && !pool.has('review')) || (translates && !pool.has('translate'))) {
        notReached++
        return
      }
      const label = { collectionTitle: plan.category, zipName: plan.zip }
      const { context, draft, preview, poster } = plan
      let outcome = 'done'
      progress.start(label)
      if (plan.decor) {
        const read = gemini => readPoster({ context, draft, poster, gemini, fonts, save: store.save })
        try {
          if (!plan.asksAI) await read(null)
          else if (!await withReviewer(draft, read)) outcome = 'skipped'
        } catch (error) {
          outcome = 'failed'
          log(`  Chưa đọc hiểu được poster, lần sau chạy lại: ${plan.category}/${plan.zip}: ${error.message.split('\n')[0]}`)
        }
      }
      if (outcome !== 'done' || decorOnly) {
        progress.finish(outcome, label)
        return reportUsage()
      }
      const targets = Object.fromEntries(Object.entries(plan.targets)
        .map(([language, ids]) => [language, ids.filter(id => context.layers.find(layer => layer.id === id)?.translate)])
        .filter(([, ids]) => ids.length))
      if (Object.keys(targets).length && !await translate({ context, preview, draft, targets, plan })) outcome = 'skipped'
      if (Object.keys(pendingReview(draft)).length) {
        await withReviewer(draft, async gemini => {
          for (const problem of await reviewTemplate({ context, draft, gemini, save: store.save })) log(`  Kiểm tra chéo lỗi, lần sau chạy lại: ${problem}`)
        })
      }
      if (Object.keys(draft.failures).length) outcome = 'failed'
      progress.finish(outcome, label)
      await reportUsage()
    })))
  } finally {
    progress.end()
    await reportUsage()
  }
  return { stopped: pool.stopped(), missing: pool.stopped('missing'), busy: pool.stopped('busy'), waiting, notReached, stats: pool.stats(), drafts: work.map(plan => plan.draft) }
}

export function summarize(drafts) {
  const total = { layers: 0, blocked: 0, warnings: 0, suspicious: 0, unreviewed: 0, fonts: 0, decor: 0, phrases: 0, failedLanguages: 0 }
  for (const draft of drafts) {
    total.decor += Object.values(draft.source).filter(source => source.reason === 'decoration').length
    total.failedLanguages += Object.keys(draft.failures).length
    for (const [language, entry] of Object.entries(draft.languages)) {
      total.phrases += doubtedPhrases(draft, language).length
      const layers = Object.values(entry.layers)
      const distinct = level => new Set(entry.issues.filter(issue => issue.level === level).map(issue => issue.layer)).size
      total.layers += layers.length
      total.blocked += distinct('error')
      total.warnings += distinct('warning')
      total.suspicious += layers.filter(isDoubted).length
      total.unreviewed += layers.filter(isUnchecked).length
      total.fonts += layers.filter(layer => layer.font).length
    }
  }
  return total
}
