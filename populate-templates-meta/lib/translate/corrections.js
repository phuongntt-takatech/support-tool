import { hashText, layersFor } from './context.js'
import { LANGUAGES } from './languages.js'
import { updateFonts } from './translate.js'
import { describeIssue, normalizeText, unstack, verifyLayer } from './verify.js'

export const CORRECTIONS_KIND = 'translate-corrections'

export function parseCorrections(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('not a JSON file')
  }
  if (data?.kind !== CORRECTIONS_KIND || data.version !== 1 || !Array.isArray(data.templates)) {
    throw new Error('not a corrections file from the report')
  }
  for (const item of data.templates) {
    if (typeof item?.categoryKey !== 'string' || typeof item.zipKey !== 'string' || !item.edits || typeof item.edits !== 'object') {
      throw new Error('a template in the corrections file is incomplete')
    }
  }
  return data.templates
}

/** Applies what a person changed in the report. An edit that would block publishing is refused and the old text stays. */
export function applyCorrections({ draft, context, edits, fonts, now = () => new Date().toISOString() }) {
  const result = { applied: 0, unchanged: 0, rejected: [] }
  for (const [language, layers] of Object.entries(edits)) {
    for (const [id, edit] of Object.entries(layers ?? {})) {
      const reject = reason => result.rejected.push({ language, layer: id, reason })
      const entry = Object.hasOwn(LANGUAGES, language) && Object.hasOwn(draft.languages, language) ? draft.languages[language] : null
      const layer = entry && layersFor(context, language).find(item => item.id === id)
      if (!layer || typeof edit?.text !== 'string' || typeof edit.base !== 'string') {
        reject('không có chữ này trong bản nháp')
        continue
      }
      if (draft.source[id]?.hash !== hashText(layer.text)) {
        reject('chữ gốc đã đổi, cần dịch lại trước')
        continue
      }
      const saved = entry.layers[id]
      const current = saved ? (layer.stacked ? unstack(saved.text) : saved.text) : ''
      if (normalizeText(edit.text) === current) {
        result.unchanged++
        continue
      }
      if (edit.base !== current) {
        reject('bản nháp đã đổi sau khi tạo báo cáo, hãy tạo lại báo cáo rồi sửa')
        continue
      }
      const { text, issues } = verifyLayer(layer, language, edit.text)
      const errors = issues.filter(issue => issue.level === 'error')
      if (errors.length) {
        reject(errors.map(describeIssue).join('; '))
        continue
      }
      entry.layers[id] = { text, edited: true, at: now(), before: saved?.edited ? saved.before : saved?.text ?? null }
      entry.issues = [...entry.issues.filter(issue => issue.layer !== id), ...issues]
      result.applied++
    }
  }
  if (result.applied) updateFonts({ context, draft, fonts })
  return result
}
