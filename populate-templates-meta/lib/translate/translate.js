import { QuotaExhaustedError } from '../gemini.js'
import { layersFor } from './context.js'
import { assignFonts } from './fonts.js'
import { LANGUAGE_GROUPS } from './languages.js'
import { PROMPT_VERSION, reviewRequest, translateRequest } from './prompt.js'
import { verifyLayer } from './verify.js'

const errorsOf = issues => issues.filter(issue => issue.level === 'error')

export function groupTargets(targets) {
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
    for (const layer of layersFor(context, language).filter(item => ids.includes(item.id))) {
      const { text, issues } = verifyLayer(layer, language, answer?.[language]?.[layer.id])
      const before = errorsOf(entry.issues.filter(issue => issue.layer === layer.id))
      if (onlyIfBetter && before.length && errorsOf(issues).length > before.length) continue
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
    for (const issue of errorsOf(entry?.issues ?? []).filter(item => ids.includes(item.layer))) {
      const list = retry[language] ??= []
      if (!list.includes(issue.layer)) list.push(issue.layer)
      const note = (corrections[language] ??= {})[issue.layer] ??= { previous: entry.layers[issue.layer]?.text ?? null, problems: [] }
      note.problems.push([issue.code, issue.detail].filter(Boolean).join(': '))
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

export async function translateTemplate({ context, preview, targets, draft, gemini, fonts, save, now = () => new Date().toISOString() }) {
  const answered = {}
  const ask = async (group, corrections) => {
    const { json, model } = await gemini.generateJson(translateRequest({ context, preview, targets: group, corrections }))
    applyAnswer({
      context, draft, targets: group, answer: json, onlyIfBetter: Boolean(corrections), info: { model, prompt: PROMPT_VERSION, at: now() },
    })
    updateFonts({ context, draft, fonts })
    await save(draft)
  }

  const results = await Promise.allSettled(groupTargets(targets).map(async group => {
    try {
      await ask(group)
      Object.assign(answered, group)
    } catch (error) {
      if (error instanceof QuotaExhaustedError) throw error
      for (const language of Object.keys(group)) draft.failures[language] = error.message.split('\n')[0].slice(0, 300)
      await save(draft)
    }
  }))
  const stopped = results.find(result => result.status === 'rejected')
  if (stopped) throw stopped.reason

  const { retry, corrections } = findProblems(draft, answered)
  if (Object.keys(retry).length) {
    try {
      await ask(retry, corrections)
    } catch (error) {
      if (error instanceof QuotaExhaustedError) throw error
    }
  }
}

export function pendingReview(draft) {
  const pending = {}
  for (const [language, entry] of Object.entries(draft.languages)) {
    if (Object.values(entry.layers).some(layer => !layer.review)) pending[language] = Object.keys(entry.layers)
  }
  return pending
}

export async function reviewTemplate({ context, draft, gemini, save }) {
  const results = await Promise.allSettled(groupTargets(pendingReview(draft)).map(async group => {
    const translations = Object.fromEntries(Object.keys(group).map(language => [
      language, Object.fromEntries(Object.entries(draft.languages[language].layers).map(([id, layer]) => {
        const stacked = context.layers.find(item => item.id === id)?.stacked
        return [id, stacked ? layer.text.split('\n').map(char => char || ' ').join('') : layer.text]
      })),
    ]))
    const { json, model } = await gemini.generateJson(reviewRequest({ context, translations }))
    for (const language of Object.keys(group)) {
      for (const [id, layer] of Object.entries(draft.languages[language].layers)) {
        const review = json?.[language]?.[id]
        layer.review = review && typeof review.back === 'string'
          ? { back: review.back, ok: review.ok !== false, issue: review.ok === false ? String(review.issue ?? '') : '', model }
          : { back: '', ok: null, issue: 'AI kiểm tra không trả lời', model }
      }
    }
    await save(draft)
  }))
  const quota = results.find(result => result.reason instanceof QuotaExhaustedError)
  if (quota) throw quota.reason
  return results.filter(result => result.status === 'rejected').map(result => result.reason.message.split('\n')[0])
}
