import { applyBrief, needsBrief, readBrief } from './brief.js'
import { hashText } from './context.js'
import { readRequest } from './prompt.js'
import { recheck } from './store.js'
import { updateFonts } from './translate.js'

const MOST_WORDS = 8
const FAINT = 0.5

const canChoose = layer => layer.translate || layer.decorated
const decisionFor = (layer, draft) => {
  const saved = draft?.decor?.[layer.id]
  return saved?.hash === hashText(layer.text) ? saved : null
}
const wordsOf = text => text.toLowerCase().match(/[\p{L}\p{M}\d]+/gu) ?? []
const sameText = layer => wordsOf(layer.text).join('')

/** Marks the layers that were judged to be decoration, so nothing later translates them. */
export function applyDecor(context, draft) {
  for (const layer of context.layers.filter(canChoose)) {
    const keep = Boolean(decisionFor(layer, draft)?.keep)
    Object.assign(layer, { translate: !keep, decorated: keep, action: keep ? 'keep' : 'translate', reason: keep ? 'decoration' : '' })
  }
  applyBrief(context, draft)
  return context
}

/** Text that always carries information: AI is not asked about it. */
export function surelyContent(context) {
  const layers = context.layers.filter(canChoose)
  const largest = Math.max(0, ...layers.filter(layer => (layer.look?.opacity ?? 1) >= FAINT).map(layer => layer.look?.size ?? 0))
  return new Set(layers.filter(layer => layers.length === 1
    || layer.labels.includes('datetime') || layer.protectedParts.length || /\d/.test(layer.text)
    || (!layer.labels.includes('spaced') && !layer.stacked && wordsOf(layer.text).length > MOST_WORDS)
    || (largest > 0 && layer.look?.size === largest)).map(layer => layer.id))
}

/** Layers nobody has judged yet. Text a person already corrected is content. */
export function undecided(context, draft) {
  const edited = id => Object.values(draft?.languages ?? {}).some(entry => entry.layers[id]?.edited)
  return context.layers.filter(layer => layer.translate && !decisionFor(layer, draft) && !edited(layer.id)).map(layer => layer.id)
}

export function needsAI(context, draft) {
  const content = surelyContent(context)
  return undecided(context, draft).some(id => !content.has(id))
}

export const needsReading = (context, draft) => needsAI(context, draft) || needsBrief(context, draft)

/** Moves translations of decoration aside, and brings them back when the decision is changed. */
export function syncDecor({ context, draft, fonts }) {
  applyDecor(context, draft)
  for (const layer of context.layers.filter(canChoose)) {
    const source = draft.source[layer.id]
    if (source) Object.assign(source, { action: layer.action, reason: layer.reason })
    for (const entry of Object.values(draft.languages)) {
      if (layer.decorated) {
        if (entry.layers[layer.id]) (entry.aside ??= {})[layer.id] = entry.layers[layer.id]
        delete entry.layers[layer.id]
        entry.issues = entry.issues.filter(issue => issue.layer !== layer.id)
      } else if (entry.aside?.[layer.id]) {
        entry.layers[layer.id] ??= entry.aside[layer.id]
        delete entry.aside[layer.id]
      }
    }
  }
  recheck(draft, context)
  updateFonts({ context, draft, fonts })
}

/** AI reads the poster once for all languages: what it is about, which layers belong together, what is decoration. */
export async function readPoster({ context, draft, poster, gemini, fonts, save, now = () => new Date().toISOString() }) {
  const ids = undecided(context, draft)
  const brief = needsBrief(context, draft)
  if (!ids.length && !brief) return
  const content = surelyContent(context)
  const asked = ids.filter(id => !content.has(id))
  let answer = {}
  let model = null
  if (asked.length || brief) {
    const result = await gemini.generateJson(readRequest({ context, poster, judge: asked }))
    if (!result.json || typeof result.json !== 'object' || Array.isArray(result.json)) throw new Error('AI did not describe the poster')
    answer = result.json.decor ?? {}
    model = result.model
    if (brief) draft.brief = readBrief({ context, answer: result.json, model, at: now() })
  }
  const layers = new Map(context.layers.map(layer => [layer.id, layer]))
  const wants = id => asked.includes(id) && answer[id]?.role === 'decoration'
  const staying = new Set(context.layers.filter(layer => layer.translate && !wants(layer.id)).map(sameText))
  draft.decor ??= {}
  for (const id of ids) {
    const keep = wants(id) && !staying.has(sameText(layers.get(id)))
    draft.decor[id] = {
      keep, by: asked.includes(id) ? 'ai' : 'code', reason: keep || !wants(id) ? String(answer[id]?.reason ?? '') : 'Trùng với một chữ được dịch',
      hash: hashText(layers.get(id).text), at: now(), ...(model && asked.includes(id) ? { model } : {}),
    }
  }
  syncDecor({ context, draft, fonts })
  await save(draft)
}

/** choices: { <layer id>: true to keep it as decoration, false to translate it } */
export function chooseDecor({ context, draft, choices, fonts, now = () => new Date().toISOString() }) {
  const result = { changed: 0, rejected: [] }
  for (const [id, keep] of Object.entries(choices)) {
    const layer = context.layers.find(item => item.id === id && canChoose(item))
    if (!layer || typeof keep !== 'boolean' || draft.source[id]?.hash !== hashText(layer.text)) {
      result.rejected.push({ language: 'trang trí', layer: id, reason: 'không có chữ này hoặc chữ gốc đã đổi' })
      continue
    }
    const before = decisionFor(layer, draft)
    if (before?.by === 'person' && before.keep === keep) continue
    draft.decor ??= {}
    draft.decor[id] = { keep, by: 'person', reason: before?.reason ?? '', hash: hashText(layer.text), at: now() }
    result.changed++
  }
  if (result.changed) syncDecor({ context, draft, fonts })
  return result
}
