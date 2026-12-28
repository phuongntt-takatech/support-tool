import prices from './data/prices.json' with { type: 'json' }
import { doubtedPhrases } from './brief.js'
import { LANGUAGE_CODES } from './languages.js'

export const LIMITS = { blocked: 0.01, edited: 0.05, caught: 0.5 }

const draftId = draft => `${draft.categoryKey}/${draft.zipKey}`
const ratio = (part, whole) => (whole ? part / whole : null)

/** Template and language pairs every trial has, so that trials are compared on the same text. */
export function sharedPairs(trials) {
  const pairsOf = trial => trial.drafts.flatMap(draft => Object.keys(draft.languages).map(language => `${draftId(draft)}|${language}`))
  const [first, ...others] = trials.map(trial => new Set(pairsOf(trial)))
  return new Set([...first].filter(pair => others.every(set => set.has(pair))))
}

export function measureQuality(drafts, pairs) {
  const total = { templates: new Set(), pairs: 0, texts: 0, blocked: 0, warnings: 0, doubted: 0, unreviewed: 0, edited: 0 }
  const checked = { pairs: 0, texts: 0, edited: 0, judged: 0, caught: 0, caughtByRules: 0, flagged: 0, flaggedRight: 0 }
  const byLanguage = {}
  for (const draft of drafts) {
    for (const [language, entry] of Object.entries(draft.languages)) {
      if (!pairs.has(`${draftId(draft)}|${language}`)) continue
      const layersWith = level => new Set(entry.issues.filter(issue => issue.level === level).map(issue => issue.layer))
      const errors = layersWith('error')
      const inDoubt = new Set(doubtedPhrases(draft, language).flatMap(phrase => phrase.layers.map(id => entry.layers[id])))
      const layers = Object.values(entry.layers)
      total.templates.add(draftId(draft))
      total.pairs++
      total.texts += new Set([...Object.keys(entry.layers), ...errors]).size
      total.blocked += errors.size
      total.warnings += layersWith('warning').size
      total.edited += layers.filter(layer => layer.edited).length
      total.unreviewed += layers.filter(layer => !layer.review && !layer.edited).length
      const reviewOf = layer => (layer.edited ? layer.was?.review : inDoubt.has(layer) ? { ok: false } : layer.review)
      total.doubted += layers.filter(layer => reviewOf(layer)?.ok === false).length

      if (!entry.checked) continue
      const row = byLanguage[language] ??= { texts: 0, edited: 0 }
      checked.pairs++
      for (const layer of layers) {
        checked.texts++
        row.texts++
        if (layer.edited) { checked.edited++; row.edited++ }
        const review = reviewOf(layer)
        if (typeof review?.ok !== 'boolean') continue
        if (layer.edited) {
          checked.judged++
          if (!review.ok) checked.caught++
          if (layer.was.codes.length) checked.caughtByRules++
        }
        if (!review.ok) {
          checked.flagged++
          if (layer.edited) checked.flaggedRight++
        }
      }
    }
  }
  return { ...total, templates: total.templates.size, checked, byLanguage }
}

export function priceOf(model, date) {
  return prices.models[model]?.filter(price => price.from <= date).at(-1) ?? null
}

const costOf = (price, input, output) => (price ? (input * price.input + output * price.output) / 1e6 : null)

export function measureUsage(runs) {
  const usage = { runs: runs.length, minutes: 0, resentTexts: 0, translate: { requests: 0, input: 0, output: 0 }, review: { requests: 0, input: 0, output: 0 } }
  for (const run of runs) {
    usage.minutes += run.durationMs / 60000
    usage.resentTexts += run.resentTexts
    for (const role of ['translate', 'review']) {
      for (const key of ['requests', 'input', 'output']) usage[role][key] += run[role][key]
    }
  }
  return usage
}

/** The prompt grows with the number of templates, the answer with the amount of text. */
export function estimateAll({ usage, drafts, setup, population, rpm, date }) {
  const done = { translate: { pairs: 0, texts: 0 }, review: { pairs: 0, texts: 0 } }
  for (const draft of drafts) {
    for (const entry of Object.values(draft.languages)) {
      const layers = Object.values(entry.layers)
      const reviewed = layers.filter(layer => layer.review || layer.was?.review).length
      done.translate.pairs++
      done.translate.texts += layers.length
      if (reviewed) done.review.pairs++
      done.review.texts += reviewed
    }
  }
  const roles = {}
  for (const [role, model] of [['translate', setup.model], ['review', setup.reviewModel]]) {
    const { pairs, texts } = done[role]
    if (!pairs || !texts || !usage[role].requests) { roles[role] = null; continue }
    const perTemplate = population.withText * LANGUAGE_CODES.length / pairs
    const input = usage[role].input * perTemplate
    const output = usage[role].output * population.texts / texts
    const requests = Math.round(usage[role].requests * perTemplate)
    roles[role] = { model, requests, hours: requests / rpm / 60, cost: costOf(priceOf(model, date), input, output) }
  }
  return roles
}

const verdict = (value, passes) => (value === null ? 'none' : passes(value) ? 'pass' : 'fail')

export function judge(quality) {
  const { checked } = quality
  const blocked = ratio(quality.blocked, quality.texts)
  const caught = ratio(checked.caught, checked.judged)
  const languages = Object.entries(quality.byLanguage).map(([language, row]) => ({ language, ...row, share: ratio(row.edited, row.texts) }))
  const worst = languages.reduce((top, item) => (item.share > (top?.share ?? -1) ? item : top), null)
  return {
    blocked: { value: blocked, result: verdict(blocked, value => value < LIMITS.blocked) },
    edited: { value: worst?.share ?? null, language: worst?.language ?? null, result: verdict(worst?.share ?? null, value => value < LIMITS.edited) },
    caught: { value: caught, result: verdict(caught, value => value >= LIMITS.caught) },
  }
}

export function evaluateTrials(trials, { population, rpm, date }) {
  const pairs = sharedPairs(trials)
  return {
    pairs,
    trials: trials.map(trial => {
      const quality = measureQuality(trial.drafts, pairs)
      const usage = measureUsage(trial.runs)
      return { name: trial.name, setup: trial.setup, quality, usage, verdicts: judge(quality), estimate: estimateAll({ usage, drafts: trial.drafts, setup: trial.setup, population, rpm, date }) }
    }),
  }
}
