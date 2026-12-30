import { isDeepStrictEqual } from 'node:util'
import { encodeKey } from '../keys.js'
import { chunkUpdates } from '../publish.js'
import { doubtedPhrases, isDoubted, isUnchecked } from './brief.js'
import { layersFor } from './context.js'
import { applyDecor, needsAI } from './decor.js'
import { TRANSLATIONS_PATH } from './firebase.js'
import { DEFAULT_FONT } from './fonts.js'
import { LANGUAGE_CODES } from './languages.js'
import { addLayout, planTemplate, recheck } from './store.js'
import { updateFonts } from './translate.js'
import { describeIssue } from './verify.js'

const ALLOWED_ROOT = 'poster-maker/debug-template-translations'
const MISSING = 'thiếu bản dịch'
const MAX_BATCH_BYTES = 2 * 1024 * 1024

/** Paths are relative to debug-template-translations: <language>/<category key>/<zip key>. */
export function assertSafeUpdates(updates, categories) {
  if (TRANSLATIONS_PATH !== ALLOWED_ROOT) throw new Error(`Refusing to write: unexpected root ${TRANSLATIONS_PATH}`)
  const known = new Map(categories.map(category => [category.key, new Set(category.zips.map(encodeKey))]))
  for (const [path, value] of Object.entries(updates)) {
    const refuse = reason => { throw new Error(`Refusing to write anything: ${reason} (${path})`) }
    const parts = path.split('/')
    if (parts.length !== 3) refuse('a path must have exactly three levels')
    if (parts.some(part => !part || part !== part.trim() || part !== encodeKey(part))) refuse('a path has an invalid key')
    const [language, categoryKey, zipKey] = parts
    if (!LANGUAGE_CODES.includes(language)) refuse('unknown language')
    if (!known.get(categoryKey)?.has(zipKey)) refuse('the template is not in the debug tree')

    const layers = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : []
    if (!layers.length) refuse('an empty value would delete data')
    for (const [id, layer] of layers) {
      if (!id || id !== encodeKey(id)) refuse('invalid layer name')
      if (typeof layer?.text !== 'string' || !layer.text.trim()) refuse(`layer ${id} has no text`)
      if (Object.keys(layer).some(key => key !== 'text' && key !== 'font')) refuse(`layer ${id} has an unexpected field`)
      if ('font' in layer && (typeof layer.font !== 'string' || !layer.font)) refuse(`layer ${id} has an invalid font`)
    }
  }
}

/** Decides what one draft may publish. published: { <language>: value on Firebase or undefined } */
export function planPublish({ draft, context, published, fonts, replace = false, complete = false }) {
  const plan = planLanguages({ draft, context, published, fonts, replace })
  if (!complete || (!plan.absent.length && !plan.blocked.length)) return plan
  const short = plan.blocked.filter(item => item.reason.startsWith(MISSING)).length
  const reasons = [
    plan.absent.length && `chưa dịch ${plan.absent.length} ngôn ngữ`,
    short && `${short} ngôn ngữ còn thiếu chữ`,
    plan.blocked.length > short && `${plan.blocked.length - short} ngôn ngữ bị chặn`,
  ].filter(Boolean)
  return { ...mergePlans([]), blocked: plan.blocked, held: [`chưa đủ ${LANGUAGE_CODES.length} ngôn ngữ (${reasons.join(', ')})`] }
}

function planLanguages({ draft, context, published, fonts, replace }) {
  const plan = { absent: [], held: [], add: {}, replace: {}, same: [], existing: [], blocked: [], warnings: 0, suspicious: 0, unreviewed: 0 }
  applyDecor(context, draft)
  const { changed } = planTemplate({ context, draft })
  const removed = Object.keys(draft.source).filter(id => !context.layers.some(layer => layer.id === id))
  if (changed.length || removed.length) {
    plan.blocked.push({ language: null, reason: `chữ gốc đã đổi (${[...changed, ...removed].join(', ')}), cần dịch lại` })
    return plan
  }
  if (needsAI(context, draft)) {
    plan.blocked.push({ language: null, reason: 'chưa xét chữ nào là trang trí, chạy lại "run" cho template này' })
    return plan
  }
  addLayout(draft, context)
  recheck(draft, context)
  updateFonts({ context, draft, fonts })

  for (const language of LANGUAGE_CODES) {
    const entry = draft.languages[language]
    const old = published[language]
    const required = layersFor(context, language)
    if (!required.length) continue
    if (!entry) {
      if (required.some(({ id }) => !old?.[id]?.text)) plan.absent.push(language)
      continue
    }
    const value = {}
    const missing = []
    for (const { id } of required) {
      const layer = entry.layers[id]
      if (layer) value[id] = { text: layer.text, ...(layer.font ? { font: layer.font } : {}) }
      else if (old?.[id]?.text) value[id] = old[id]
      else missing.push(id)
    }
    const reasons = [
      ...(missing.length ? [`${MISSING} ${missing.join(', ')}`] : []),
      ...entry.issues.filter(issue => issue.level === 'error' && entry.layers[issue.layer] && value[issue.layer]).map(issue => `${issue.layer}: ${describeIssue(issue)}`),
      ...Object.entries(value).filter(([, layer]) => layer.font && layer.font !== DEFAULT_FONT && !fonts.has(layer.font)).map(([id, layer]) => `${id}: font không có trong app (${layer.font})`),
    ]
    if (reasons.length) {
      plan.blocked.push({ language, reason: reasons.join('; ') })
      continue
    }
    const path = `${language}/${draft.categoryKey}/${draft.zipKey}`
    if (old !== undefined && old !== null) {
      if (isDeepStrictEqual(old, value)) {
        plan.same.push(path)
        continue
      }
      if (!replace) {
        plan.existing.push(path)
        continue
      }
      plan.replace[path] = value
    } else plan.add[path] = value

    const layers = required.map(({ id }) => entry.layers[id]).filter(Boolean)
    plan.warnings += new Set(entry.issues.filter(issue => issue.level === 'warning').map(issue => issue.layer)).size
    plan.suspicious += layers.filter(isDoubted).length + doubtedPhrases(draft, language).length
    plan.unreviewed += layers.filter(isUnchecked).length
  }
  return plan
}

export function mergePlans(plans) {
  return plans.reduce((all, plan) => ({
    add: { ...all.add, ...plan.add },
    replace: { ...all.replace, ...plan.replace },
    same: [...all.same, ...plan.same],
    existing: [...all.existing, ...plan.existing],
    blocked: [...all.blocked, ...plan.blocked],
    held: [...all.held, ...plan.held],
    absent: [...all.absent, ...plan.absent],
    warnings: all.warnings + plan.warnings,
    suspicious: all.suspicious + plan.suspicious,
    unreviewed: all.unreviewed + plan.unreviewed,
  }), { absent: [], held: [], add: {}, replace: {}, same: [], existing: [], blocked: [], warnings: 0, suspicious: 0, unreviewed: 0 })
}

/**
 * The only place that writes to Firebase. The write goes through a reference to debug-template-translations,
 * so its relative paths cannot reach another node.
 * read: (paths) => { <path>: current value or null }, always from the server.
 */
export async function publishUpdates({ db, plan, categories, before, read, backup, maxBytes = MAX_BATCH_BYTES }) {
  const updates = { ...plan.add, ...plan.replace }
  const paths = Object.keys(updates)
  if (!paths.length) return { written: 0 }
  assertSafeUpdates(updates, categories)

  const current = await read(paths)
  const moved = paths.filter(path => !isDeepStrictEqual(current[path] ?? null, before[path] ?? null))
  if (moved.length) throw new Error(`Firebase changed since the preview, nothing was written: ${moved.slice(0, 5).join(', ')}`)
  if (paths.some(path => path in plan.add && (current[path] ?? null) !== null)) throw new Error('A new entry already exists on Firebase, nothing was written.')
  await backup({ root: ALLOWED_ROOT, before: Object.fromEntries(paths.map(path => [path, current[path] ?? null])), after: updates })

  for (const chunk of chunkUpdates(updates, maxBytes, { translationsPath: ALLOWED_ROOT })) {
    assertSafeUpdates(chunk, categories)
    await db.ref(ALLOWED_ROOT).update(chunk)
  }

  const after = await read(paths)
  const wrong = paths.filter(path => !isDeepStrictEqual(after[path] ?? null, updates[path]))
  if (wrong.length) throw new Error(`Written, but ${wrong.length} entries read back differently: ${wrong.slice(0, 5).join(', ')}`)
  return { written: paths.length }
}
