import { QuotaExhaustedError } from '../gemini.js'
import { phraseDoubt, readPhrases } from './brief.js'
import { layersFor } from './context.js'
import { assignFonts } from './fonts.js'
import { LANGUAGE_GROUPS } from './languages.js'
import { PROMPT_VERSION, reviewRequest, translateRequest } from './prompt.js'
import { needsRetry, unstack, verifyLayer } from './verify.js'

const SMALL_REQUEST = 30
const HINTS = {
  missing: 'the layer is missing',
  empty: 'the translation is empty',
  lines: 'wrong number of lines',
  digits: 'use only the digits 0-9',
  numbers: 'numbers do not match the original or the approved times',
  protected: 'a protected part was changed or lost',
  script: 'not written in the script of the language',
  latin: 'words left in Latin letters, translate or transliterate them',
  english: 'English words left untranslated',
}

const severity = issues => issues.filter(needsRetry).reduce((sum, issue) => sum + (issue.level === 'error' ? 10 : 1), 0)

export function groupTargets(targets) {
  const size = Object.values(targets).reduce((sum, ids) => sum + ids.length, 0)
  if (size && size <= SMALL_REQUEST) return [targets]
  return LANGUAGE_GROUPS
    .map(group => Object.fromEntries(group.filter(language => targets[language]?.length).map(language => [language, targets[language]])))
    .filter(group => Object.keys(group).length)
}

function entryFor(draft, language) {
  return draft.languages[language] ??= { layers: {}, issues: [], fontChanges: [] }
}

function storeLayer(entry, id, text, issues, info) {
  entry.issues = [...entry.issues.filter(issue => issue.layer !== id), ...issues]
  if (text === null) delete entry.layers[id]
  else entry.layers[id] = { text, ...info }
}

function applyAnswer({ context, draft, targets, answer, info, onlyIfBetter = false }) {
  for (const [language, ids] of Object.entries(targets)) {
    const entry = entryFor(draft, language)
    delete entry.checked
    for (const layer of layersFor(context, language).filter(item => ids.includes(item.id))) {
      const { text, issues } = verifyLayer(layer, language, answer?.[language]?.[layer.id])
      const before = entry.issues.filter(issue => issue.layer === layer.id)
      if (onlyIfBetter && entry.layers[layer.id] && severity(issues) > severity(before)) continue
      storeLayer(entry, layer.id, text, issues, info)
    }
    delete draft.failures[language]
  }
}

function findProblems(draft, targets) {
  const retry = {}
  const corrections = {}
  for (const [language, ids] of Object.entries(targets)) {
    const entry = draft.languages[language]
    for (const issue of (entry?.issues ?? []).filter(item => needsRetry(item) && ids.includes(item.layer))) {
      const list = retry[language] ??= []
      if (!list.includes(issue.layer)) list.push(issue.layer)
      const note = (corrections[language] ??= {})[issue.layer] ??= { previous: entry.layers[issue.layer]?.text ?? null, problems: [] }
      note.problems.push([HINTS[issue.code], issue.detail].filter(Boolean).join(': '))
    }
    for (const id of entry ? ids : []) {
      const doubt = phraseDoubt(draft, language, id)
      if (!doubt) continue
      const list = retry[language] ??= []
      if (!list.includes(id)) list.push(id)
      const note = (corrections[language] ??= {})[id] ??= { previous: entry.layers[id].text, problems: [] }
      note.problems.push(`The whole phrase reads "${doubt.text}": ${doubt.review.issue}`)
    }
  }
  return { retry, corrections }
}

export function updateFonts({ context, draft, fonts }) {
  for (const [language, entry] of Object.entries(draft.languages)) {
    const layers = context.layers
      .filter(layer => entry.layers[layer.id])
      .map(layer => ({ id: layer.id, fontName: layer.fontName, source: layer.text, text: entry.layers[layer.id].text }))
    const result = assignFonts({ fonts, language, layers })
    for (const { id } of layers) {
      if (result.fonts[id]) entry.layers[id].font = result.fonts[id]
      else delete entry.layers[id].font
    }
    entry.fontChanges = result.changes
  }
}

const savedText = draft => (language, id) => {
  const text = draft.languages[language]?.layers[id]?.text
  return text && draft.source[id]?.stacked ? unstack(text) : text
}

export async function translateTemplate({ context, preview, targets, draft, gemini, fonts, save, onDone = () => {}, now = () => new Date().toISOString() }) {
  const answered = {}
  const ask = async (group, corrections) => {
    const { json, model } = await gemini.generateJson(translateRequest({ context, preview, targets: group, corrections, textOf: savedText(draft) }))
    applyAnswer({
      context, draft, targets: group, answer: json, onlyIfBetter: Boolean(corrections), info: { model, prompt: PROMPT_VERSION, at: now() },
    })
    updateFonts({ context, draft, fonts })
    await save(draft)
  }

  const results = await Promise.allSettled(groupTargets(targets).map(async group => {
    try {
      const known = findProblems(draft, group)
      const corrected = Object.keys(known.retry)
      await ask(group, corrected.length ? known.corrections : undefined)
      onDone(Object.keys(group))
      for (const [language, ids] of Object.entries(group)) {
        const first = ids.filter(id => !known.retry[language]?.includes(id))
        if (first.length) answered[language] = first
      }
    } catch (error) {
      if (error instanceof QuotaExhaustedError) throw error
      for (const language of Object.keys(group)) draft.failures[language] = error.message.split('\n')[0].slice(0, 300)
      onDone(Object.keys(group))
      await save(draft)
    }
  }))
  const stopped = results.find(result => result.status === 'rejected')
  if (stopped) throw stopped.reason

  const { retry, corrections } = findProblems(draft, answered)
  const resentTexts = Object.values(retry).reduce((sum, ids) => sum + ids.length, 0)
  if (Object.keys(retry).length) {
    try {
      await ask(retry, corrections)
    } catch (error) {
      if (error instanceof QuotaExhaustedError) throw error
    }
  }
  return { resentTexts }
}

export function pendingReview(draft) {
  const pending = {}
  for (const [language, entry] of Object.entries(draft.languages)) {
    const ids = Object.keys(entry.layers).filter(id => !entry.layers[id].review && !entry.layers[id].edited)
    for (const phrase of readPhrases(draft, language)) {
      if (!phrase.review && !phrase.edited) ids.push(...phrase.layers.filter(id => !ids.includes(id)))
    }
    if (ids.length) pending[language] = ids
  }
  return pending
}

export async function reviewTemplate({ context, draft, gemini, save }) {
  const results = await Promise.allSettled(groupTargets(pendingReview(draft)).map(async group => {
    const translations = Object.fromEntries(Object.entries(group).map(([language, ids]) => [
      language, Object.fromEntries(ids.map(id => {
        const { text } = draft.languages[language].layers[id]
        const stacked = context.layers.find(item => item.id === id)?.stacked
        return [id, stacked ? unstack(text) : text]
      })),
    ]))
    const phrases = Object.fromEntries(Object.entries(group).map(([language, ids]) => [
      language, readPhrases(draft, language).filter(phrase => !phrase.edited && phrase.layers.some(id => ids.includes(id))),
    ]))
    const { json, model } = await gemini.generateJson(reviewRequest({
      context, translations, phrases: Object.fromEntries(Object.entries(phrases).map(([language, list]) => [language, Object.fromEntries(list.map(({ id, text }) => [id, text]))])),
    }))
    const readAnswer = review => (review && typeof review.back === 'string'
      ? { back: review.back, ok: review.ok !== false, issue: review.ok === false ? String(review.issue ?? '') : '', model }
      : { back: '', ok: null, issue: 'AI kiểm tra không trả lời', model })
    for (const [language, ids] of Object.entries(group)) {
      const answers = json?.[language] ?? {}
      const covered = new Set(phrases[language].filter(({ id }) => typeof answers[id]?.back === 'string').flatMap(({ layers }) => layers))
      for (const id of ids) {
        const review = readAnswer(answers[id])
        // AI often answers for the phrase only. Its verdict is kept there, so the layer is not in doubt itself.
        draft.languages[language].layers[id].review = review.ok === null && covered.has(id) ? { back: '', ok: true, issue: '', model } : review
      }
      for (const { id, text } of phrases[language]) (draft.languages[language].phrases ??= {})[id] = { text, ...readAnswer(json?.[language]?.[id]) }
    }
    await save(draft)
  }))
  const quota = results.find(result => result.reason instanceof QuotaExhaustedError)
  if (quota) throw quota.reason
  return results.filter(result => result.status === 'rejected').map(result => result.reason.message.split('\n')[0])
}
