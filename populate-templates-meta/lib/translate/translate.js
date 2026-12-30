import { EmptyResponseError, InvalidJsonError, QuotaExhaustedError } from '../gemini.js'
import { phraseDoubt, readPhrases } from './brief.js'
import { layersFor } from './context.js'
import { copyToEchoes, echoInContext, echoOf } from './echo.js'
import { assignFonts } from './fonts.js'
import { LANGUAGE_CODES } from './languages.js'
import { modelsOf } from './models.js'
import { posterName, PROMPT_VERSION, reviewRequest, translateRequest, translateTogetherRequest } from './prompt.js'
import { needsRetry, unstack, verifyLayer } from './verify.js'

// One answer holds about 65,000 tokens. A text costs its length plus the JSON and the thinking around it.
const REQUEST_LOAD = 10000
const TEXT_LOAD = 20
const MOST_GROUPS = 3
// A strong model hangs for minutes and then fails when it has to write all 43 languages at once.
const MOST_LANGUAGES = 22
const MOST_SPLITS = 2
// Answers of this size are known to arrive. Posters are only put together up to here.
const TOGETHER_LOAD = 7500
export const MOST_POSTERS = 6
const REVIEW_REPEATS = 2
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

function splitTargets(targets, parts) {
  const languages = LANGUAGE_CODES.filter(language => targets[language]?.length)
  const count = Math.min(parts, languages.length)
  const groups = []
  for (let index = 0, start = 0; index < count; index++) {
    const size = Math.ceil((languages.length - start) / (count - index))
    groups.push(Object.fromEntries(languages.slice(start, start + size).map(language => [language, targets[language]])))
    start += size
  }
  return groups
}

function loadOf(targets, context) {
  const lengths = new Map(context.layers.map(layer => [layer.id, layer.text.length]))
  return Object.values(targets).flat().reduce((sum, id) => sum + (lengths.get(id) ?? 0) + TEXT_LOAD, 0)
}

const partsFor = (load, languages, mostLanguages) => Math.min(MOST_GROUPS, Math.max(Math.ceil(load / REQUEST_LOAD), Math.ceil(languages / mostLanguages)))

/** Two requests for a normal poster, three when it has a lot of text. The review writes little, so it may take all languages. */
export function groupTargets(targets, context, mostLanguages = MOST_LANGUAGES) {
  return splitTargets(targets, partsFor(loadOf(targets, context), Object.keys(targets).length, mostLanguages))
}

const allLanguages = posters => Object.fromEntries(posters.flatMap(({ targets }) => Object.keys(targets)).map(language => [language, [true]]))

/** The requests for posters that are translated together. posters: [{ context, targets, ... }] */
export function groupPosters(posters) {
  if (posters.length === 1) return groupTargets(posters[0].targets, posters[0].context).map(targets => [{ ...posters[0], targets }])
  const languages = allLanguages(posters)
  const load = posters.reduce((sum, { targets, context }) => sum + loadOf(targets, context), 0)
  return splitTargets(languages, partsFor(load, Object.keys(languages).length, MOST_LANGUAGES)).map(group => posters
    .map(poster => ({ ...poster, targets: Object.fromEntries(Object.entries(poster.targets).filter(([language]) => group[language])) }))
    .filter(({ targets }) => Object.keys(targets).length))
}

const isStarted = draft => Object.values(draft.languages).some(entry => modelsOf(entry).length)

/** The first poster and those after it that fit in the same requests. A poster that one model already began stays alone. */
export function takeTogether(posters) {
  const [first, ...others] = posters
  const taken = [first]
  if (isStarted(first.draft)) return taken
  for (const poster of others.filter(({ draft }) => !isStarted(draft))) {
    if (taken.length === MOST_POSTERS) break
    const all = [...taken, poster]
    const load = all.reduce((sum, { targets, context }) => sum + loadOf(targets, context), 0)
    if (load <= TOGETHER_LOAD * Math.ceil(Object.keys(allLanguages(all)).length / MOST_LANGUAGES)) taken.push(poster)
  }
  return taken
}

const isCut = error => error instanceof InvalidJsonError || error instanceof EmptyResponseError
const halvesOf = group => (Object.keys(group).length < 2 ? null : splitTargets(group, 2))

/** An answer that was cut off or is not JSON is asked again in smaller pieces. */
async function inPieces(group, ask, piecesOf, splits = 0) {
  try {
    await ask(group)
  } catch (error) {
    if (error instanceof QuotaExhaustedError) throw error
    const pieces = piecesOf(group, error, splits)
    if (!pieces) throw error
    let failure
    for (const piece of pieces) {
      try {
        await inPieces(piece, ask, piecesOf, splits + 1)
      } catch (problem) {
        if (problem instanceof QuotaExhaustedError) throw problem
        failure = problem
      }
    }
    if (failure) throw failure
  }
}

const inHalves = (group, ask) => inPieces(group, ask, (part, error, splits) => (isCut(error) && splits < MOST_SPLITS ? halvesOf(part) : null))

/** One poster that AI refuses must not hold up the others, so posters are taken apart first. */
const apart = (posters, ask) => inPieces(posters, ask, (part, error, splits) => {
  if (part.length > 1) return part.map(poster => [poster])
  return isCut(error) && splits < MOST_SPLITS ? halvesOf(part[0].targets)?.map(targets => [{ ...part[0], targets }]) ?? null : null
})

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
    for (const layer of layersFor(context, language).filter(item => ids.includes(item.id) && !echoInContext(context, item.id))) {
      const { text, issues } = verifyLayer(layer, language, answer?.[language]?.[layer.id])
      const before = entry.issues.filter(issue => issue.layer === layer.id)
      if (onlyIfBetter && entry.layers[layer.id] && severity(issues) > severity(before)) continue
      storeLayer(entry, layer.id, text, issues, info)
    }
    copyToEchoes(draft, language)
    delete draft.failures[language]
  }
}

function findProblems(draft, targets) {
  const retry = {}
  const corrections = {}
  for (const [language, ids] of Object.entries(targets)) {
    const entry = draft.languages[language]
    for (const issue of (entry?.issues ?? []).filter(item => needsRetry(item) && item.code !== 'echo' && ids.includes(item.layer))) {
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

/** posters: [{ context, preview, draft, targets }]. onDone(poster draft, languages) is called for what needs no other model. */
export async function translatePosters({ posters, gemini, fonts, save, onDone = () => {}, now = () => new Date().toISOString() }) {
  const answered = new Map(posters.map(({ draft }) => [draft, {}]))
  const ask = async part => {
    const requests = part.map(({ context, preview, draft, targets, corrections }) => ({ context, preview, targets, corrections, textOf: savedText(draft) }))
    const { json, model } = await gemini.generateJson({ ...(part.length > 1 ? translateTogetherRequest(requests) : translateRequest(requests[0])), attempts: 1 })
    for (const [index, { context, draft, targets, corrections }] of part.entries()) {
      applyAnswer({
        context, draft, targets, answer: part.length > 1 ? json?.[posterName(index)] : json, onlyIfBetter: Boolean(corrections), info: { model, prompt: PROMPT_VERSION, at: now() },
      })
      updateFonts({ context, draft, fonts })
      await save(draft)
    }
  }

  const results = await Promise.allSettled(groupPosters(posters).map(async group => {
    const open = new Map(group.map(({ draft, targets }) => [draft, new Set(Object.keys(targets))]))
    try {
      await apart(group, async part => {
        const known = part.map(({ draft, targets }) => findProblems(draft, targets))
        await ask(part.map((poster, index) => ({ ...poster, corrections: Object.keys(known[index].retry).length ? known[index].corrections : undefined })))
        for (const [index, { draft, targets }] of part.entries()) {
          onDone(draft, Object.keys(targets))
          for (const [language, ids] of Object.entries(targets)) {
            open.get(draft).delete(language)
            const first = ids.filter(id => !known[index].retry[language]?.includes(id))
            if (first.length) answered.get(draft)[language] = first
          }
        }
      })
    } catch (error) {
      if (error instanceof QuotaExhaustedError) throw error
      for (const [draft, languages] of open) {
        if (!languages.size) continue
        for (const language of languages) draft.failures[language] = error.message.split('\n')[0].slice(0, 300)
        onDone(draft, [...languages])
        await save(draft)
      }
    }
  }))
  const stopped = results.find(result => result.status === 'rejected')
  if (stopped) throw stopped.reason

  const again = posters.map(poster => {
    const { retry, corrections } = findProblems(poster.draft, answered.get(poster.draft))
    return { ...poster, targets: retry, corrections }
  }).filter(({ targets }) => Object.keys(targets).length)
  const resentTexts = again.flatMap(({ targets }) => Object.values(targets)).reduce((sum, ids) => sum + ids.length, 0)
  if (again.length) {
    try {
      await apart(again, ask)
    } catch (error) {
      if (error instanceof QuotaExhaustedError) throw error
    }
  }
  return { resentTexts }
}

export function pendingReview(draft) {
  const pending = {}
  for (const [language, entry] of Object.entries(draft.languages)) {
    const open = Object.keys(entry.layers).filter(id => !entry.layers[id].edited && !echoOf(draft, id))
    const unanswered = open.every(id => (entry.layers[id].review?.ok ?? null) === null)
    const ids = open.filter(id => unanswered || !entry.layers[id].review)
    for (const phrase of readPhrases(draft, language)) {
      if (!phrase.review && !phrase.edited) ids.push(...phrase.layers.filter(id => !ids.includes(id)))
    }
    if (ids.length) pending[language] = ids
  }
  return pending
}

export async function reviewTemplate({ context, draft, gemini, save }) {
  const unanswered = []
  const review = async (group, repeats = REVIEW_REPEATS) => {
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
    const { json, model } = await gemini.generateJson({
      ...reviewRequest({
        context, translations, phrases: Object.fromEntries(Object.entries(phrases).map(([language, list]) => [language, Object.fromEntries(list.map(({ id, text }) => [id, text]))])),
      }),
      attempts: 1,
    })
    const skipped = Object.keys(group).filter(language => !Object.keys(json?.[language] ?? {}).length)
    const readAnswer = review => (review && typeof review.back === 'string'
      ? { back: review.back, ok: review.ok !== false, issue: review.ok === false ? String(review.issue ?? '') : '', model }
      : { back: '', ok: null, issue: 'AI kiểm tra không trả lời', model })
    for (const [language, ids] of Object.entries(group)) {
      if (skipped.includes(language)) continue
      const answers = json?.[language] ?? {}
      const covered = new Set(phrases[language].filter(({ id }) => typeof answers[id]?.back === 'string').flatMap(({ layers }) => layers))
      for (const id of ids) {
        const review = readAnswer(answers[id])
        // AI often answers for the phrase only. Its verdict is kept there, so the layer is not in doubt itself.
        draft.languages[language].layers[id].review = review.ok === null && covered.has(id) ? { back: '', ok: true, issue: '', model } : review
      }
      for (const { id, text } of phrases[language]) (draft.languages[language].phrases ??= {})[id] = { text, ...readAnswer(json?.[language]?.[id]) }
      copyToEchoes(draft, language)
    }
    await save(draft)
    if (!skipped.length) return
    if (!repeats) return void unanswered.push(...skipped)
    const rest = Object.fromEntries(skipped.map(language => [language, group[language]]))
    for (const half of splitTargets(rest, 2)) await inHalves(half, part => review(part, repeats - 1))
  }
  const results = await Promise.allSettled(groupTargets(pendingReview(draft), context, Infinity).map(group => inHalves(group, part => review(part))))
  const quota = results.find(result => result.reason instanceof QuotaExhaustedError)
  if (quota) throw quota.reason
  return [
    ...results.filter(result => result.status === 'rejected').map(result => result.reason.message.split('\n')[0]),
    ...(unanswered.length ? [`AI không trả lời ${unanswered.join(', ')}`] : []),
  ]
}
