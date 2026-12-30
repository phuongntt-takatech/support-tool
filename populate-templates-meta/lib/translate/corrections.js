import { phraseDoubt } from './brief.js'
import { hashText, layersFor } from './context.js'
import { applyDecor, chooseDecor } from './decor.js'
import { copyToEchoes, echoOf } from './echo.js'
import { LANGUAGES } from './languages.js'
import { updateFonts } from './translate.js'
import { describeIssue, normalizeText, unstack, verifyLayer } from './verify.js'

export const CORRECTIONS_KIND = 'translate-corrections'

/** A trial and the main draft can hold the same template, so a file only fits the place it was made for. */
export function parseCorrections(text, trial = null) {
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
    if (typeof item?.categoryKey !== 'string' || typeof item.zipKey !== 'string' || !item.edits || typeof item.edits !== 'object' || ['checked', 'decor'].some(key => item[key] !== undefined && (item[key] === null || typeof item[key] !== 'object'))) {
      throw new Error('a template in the corrections file is incomplete')
    }
  }
  if ((data.trial ?? null) !== trial) {
    throw new Error(data.trial ? `these corrections belong to a trial, add --trial ${data.trial}` : 'these corrections belong to the main draft, leave out --trial')
  }
  return data.templates
}

/** Applies what a person changed in the report. An edit that would block publishing is refused and the old text stays. */
export function applyCorrections({ draft, context, edits, checked = {}, decor = {}, fonts, now = () => new Date().toISOString() }) {
  const result = { applied: 0, unchanged: 0, checked: 0, decor: 0, rejected: [] }
  applyDecor(context, draft)
  const choices = chooseDecor({ context, draft, choices: decor, fonts, now })
  result.decor = choices.changed
  result.rejected.push(...choices.rejected)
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
      if (echoOf(draft, id)) {
        reject(`chữ này là bóng của ${echoOf(draft, id)}, hãy sửa ${echoOf(draft, id)}`)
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
      const doubt = saved && phraseDoubt(draft, language, id)
      const was = saved?.edited ? saved.was : {
        review: doubt ? { ...saved.review, ok: false, issue: doubt.review.issue } : saved?.review ?? null,
        codes: [...new Set(entry.issues.filter(issue => issue.layer === id).map(issue => issue.code))],
      }
      entry.layers[id] = { text, edited: true, at: now(), before: saved?.edited ? saved.before : saved?.text ?? null, was }
      entry.issues = [...entry.issues.filter(issue => issue.layer !== id), ...issues]
      copyToEchoes(draft, language)
      result.applied++
    }
  }
  for (const [language, done] of Object.entries(checked)) {
    const entry = Object.hasOwn(LANGUAGES, language) && Object.hasOwn(draft.languages, language) ? draft.languages[language] : null
    if (!entry || result.rejected.some(item => item.language === language)) continue
    if (done) entry.checked = now()
    else delete entry.checked
    result.checked++
  }
  if (result.applied) updateFonts({ context, draft, fonts })
  return result
}
