import pLimit from 'p-limit'
import { createGemini, QuotaExhaustedError } from '../gemini.js'
import { encodeKey } from '../keys.js'
import { createProgress } from '../progress.js'
import { classifyLayers } from './classify.js'
import { buildContext } from './context.js'
import { loadFontSupport } from './fonts.js'
import { addLayout, newDraft, planTemplate, recheck } from './store.js'
import { pendingReview, reviewTemplate, translateTemplate } from './translate.js'

const TEMPLATES_AT_ONCE = 4
const DOWNLOADS = 6

/** Reads the templates and decides what each one needs. jobs: [{ categoryKey, category, zip }] */
export async function planJobs({ jobs, load, store, publishedOf, redo, retryFailed, discardEdits }) {
  const limit = pLimit(DOWNLOADS)
  return Promise.all(jobs.map(job => limit(async () => {
    try {
      const zipKey = encodeKey(job.zip)
      const { layers, preview } = await load(job)
      const context = buildContext({ category: job.category, zip: job.zip, layers: classifyLayers(layers) })
      const saved = await store.load(job.categoryKey, zipKey)
      if (saved && !redo) {
        addLayout(saved, context)
        recheck(saved, context)
      }
      const plan = planTemplate({ context, draft: saved, published: publishedOf(job.categoryKey, zipKey), redo, retryFailed, discardEdits })
      const draft = saved && (!redo || plan.status === 'edited') ? saved : newDraft({ categoryKey: job.categoryKey, zipKey, context })
      const review = ['changed', 'edited'].includes(plan.status) ? 0 : Object.keys(pendingReview(draft)).length
      return { ...job, ...plan, context, preview, draft, review }
    } catch (error) {
      return { ...job, status: 'error', error: error.message.split('\n')[0], targets: {}, changed: [], failed: [], review: 0 }
    }
  })))
}

export async function runPlans({ plans, config, store, log = console.log, onUsage = async () => {}, clock = Date.now, geminiFactory = createGemini }) {
  const work = plans.filter(plan => Object.keys(plan.targets).length || plan.review)
  const progress = createProgress({ total: work.length, log })
  const onEvent = event => { if (event.type === 'retry') progress.retry(event) }
  const translator = geminiFactory({ apiKey: config.apiKey, models: [config.model], rpm: config.rpm, onEvent })
  const reviewer = geminiFactory({ apiKey: config.apiKey, models: [config.reviewModel], rpm: config.rpm, onEvent })
  const fonts = await loadFontSupport()
  const limit = pLimit(TEMPLATES_AT_ONCE)
  const stopped = new Set()
  const startedAt = clock()
  let resentTexts = 0
  const roleUsage = gemini => {
    const { requests, promptTokens, outputTokens, thoughtsTokens } = gemini.stats()
    return { requests, input: promptTokens, output: outputTokens + thoughtsTokens }
  }
  const reportUsage = () => onUsage({ durationMs: clock() - startedAt, resentTexts, translate: roleUsage(translator), review: roleUsage(reviewer) })

  progress.begin()
  try {
    await Promise.all(work.map(plan => limit(async () => {
      if (stopped.size === 2) return
      const label = { collectionTitle: plan.category, zipName: plan.zip }
      const { context, draft, preview, targets } = plan
      let outcome = 'done'
      progress.start(label)
      if (Object.keys(targets).length) {
        try {
          if (stopped.has(config.model)) outcome = 'skipped'
          else resentTexts += (await translateTemplate({ context, preview, targets, draft, gemini: translator, fonts, save: store.save })).resentTexts
        } catch (error) {
          if (!(error instanceof QuotaExhaustedError)) throw error
          stopped.add(config.model)
          outcome = 'skipped'
        }
      }
      try {
        if (!stopped.has(config.reviewModel) && Object.keys(pendingReview(draft)).length) {
          for (const problem of await reviewTemplate({ context, draft, gemini: reviewer, save: store.save })) log(`  Kiểm tra chéo lỗi, lần sau chạy lại: ${problem}`)
        }
      } catch (error) {
        if (!(error instanceof QuotaExhaustedError)) throw error
        stopped.add(config.reviewModel)
      }
      if (Object.keys(draft.failures).length) outcome = 'failed'
      progress.finish(outcome, label)
      await reportUsage()
    })))
  } finally {
    progress.end()
    await reportUsage()
  }
  return { stopped: [...stopped], stats: { [config.model]: translator.stats(), [config.reviewModel]: reviewer.stats() }, drafts: work.map(plan => plan.draft) }
}

export function summarize(drafts) {
  const total = { layers: 0, blocked: 0, warnings: 0, suspicious: 0, unreviewed: 0, fonts: 0, failedLanguages: 0 }
  for (const draft of drafts) {
    total.failedLanguages += Object.keys(draft.failures).length
    for (const entry of Object.values(draft.languages)) {
      const layers = Object.values(entry.layers)
      const distinct = level => new Set(entry.issues.filter(issue => issue.level === level).map(issue => issue.layer)).size
      total.layers += layers.length
      total.blocked += distinct('error')
      total.warnings += distinct('warning')
      total.suspicious += layers.filter(layer => layer.review && !layer.review.ok).length
      total.unreviewed += layers.filter(layer => !layer.review && !layer.edited).length
      total.fonts += layers.filter(layer => layer.font).length
    }
  }
  return total
}
