import { doubtedPhrases, readPhrases } from '../brief.js'
import { hashText } from '../context.js'
import { LANGUAGE_CODES } from '../languages.js'
import { DEFAULT_FONT } from '../fonts.js'
import { describeIssue, unstack } from '../verify.js'

const displayNames = new Intl.DisplayNames('vi', { type: 'language' })
const languageName = code => displayNames.of(code).replace(/^tiếng/i, 'Tiếng')
const RTL = ['ar', 'fa', 'he']

export const pageId = draft => hashText(`${draft.categoryKey}/${draft.zipKey}`)

function fontLevel(change) {
  if (change.to === DEFAULT_FONT) return 'default'
  return change.pack === 'common' ? 'same' : 'pack'
}

/** Fonts one template needs to show its text before and after the change. */
export function fontsUsed(draft) {
  const names = new Set()
  for (const entry of Object.values(draft.languages)) {
    for (const [id, layer] of Object.entries(entry.layers)) {
      if (draft.source[id]?.fontName) names.add(draft.source[id].fontName)
      if (layer.font && layer.font !== DEFAULT_FONT) names.add(layer.font)
    }
  }
  return [...names]
}

function languageStats(entry, doubts = 0) {
  const layers = Object.values(entry.layers)
  const layersWith = level => new Set(entry.issues.filter(issue => issue.level === level).map(issue => issue.layer)).size
  const changed = level => entry.fontChanges.filter(change => fontLevel(change) === level).reduce((sum, change) => sum + change.layers.length, 0)
  return {
    layers: layers.length,
    errors: layersWith('error'),
    warnings: layersWith('warning'),
    suspicious: layers.filter(layer => layer.review && !layer.review.ok).length + doubts,
    edited: layers.filter(layer => layer.edited).length,
    fontSame: changed('same'),
    fontPack: changed('pack'),
    fontDefault: changed('default'),
  }
}

const sumStats = list => list.reduce((sum, item) => {
  for (const [key, value] of Object.entries(item)) sum[key] = (sum[key] ?? 0) + value
  return sum
}, languageStats({ layers: {}, issues: [], fontChanges: [] }))

export function templateData(draft, { image, fontFiles, trial = null }) {
  const languages = {}
  for (const code of LANGUAGE_CODES.filter(language => draft.languages[language])) {
    const entry = draft.languages[code]
    const rows = Object.keys(draft.source)
      .filter(id => entry.layers[id] || entry.issues.some(issue => issue.layer === id))
      .map(id => {
        const layer = entry.layers[id]
        const change = entry.fontChanges.find(item => item.layers.includes(id))
        return {
          id,
          text: layer ? (draft.source[id].stacked ? unstack(layer.text) : layer.text) : '',
          shown: layer?.text ?? '',
          font: layer?.font ?? draft.source[id].fontName,
          back: layer?.review?.back ?? '',
          doubt: layer?.review && !layer.review.ok ? layer.review.issue || 'AI nghi có lỗi' : '',
          state: layer?.edited ? 'edited' : layer?.review ? 'reviewed' : 'unreviewed',
          errors: entry.issues.filter(issue => issue.layer === id && issue.level === 'error').map(describeIssue),
          warnings: entry.issues.filter(issue => issue.layer === id && issue.level === 'warning').map(describeIssue),
          ...(change ? { change: { from: change.from, level: fontLevel(change), reason: change.reason, missing: change.missing, pack: change.pack } } : {}),
        }
      })
    languages[code] = { name: languageName(code), rtl: RTL.includes(code), checked: Boolean(entry.checked), rows, stats: languageStats(entry, doubtedPhrases(draft, code).length), phrases: readPhrases(draft, code).map(({ layers, review }) => ({
      layers, back: review?.back ?? '', doubt: review?.ok === false ? review.issue || 'AI nghi có lỗi' : '',
    })), joint: ['ja', 'zh-Hans', 'th'].includes(code) ? '' : ' ' }
  }
  const used = fontsUsed(draft)
  return {
    id: pageId(draft),
    trial,
    categoryKey: draft.categoryKey,
    zipKey: draft.zipKey,
    category: draft.category,
    zip: draft.zip,
    image,
    sensitive: draft.sensitive,
    source: draft.source,
    fonts: Object.fromEntries(used.filter(name => fontFiles[name]).map(name => [name, fontFiles[name]])),
    fontsMissing: used.filter(name => !fontFiles[name]),
    languages,
    notTranslated: LANGUAGE_CODES.filter(code => !draft.languages[code] || draft.languages[code].issues.some(issue => issue.code === 'missing')),
    failures: draft.failures,
    models: [...new Set(Object.values(draft.languages).flatMap(entry => Object.values(entry.layers)).filter(layer => layer.model && !layer.edited).map(layer => layer.model))],
    summary: draft.brief?.summary ?? '',
    decor: Object.entries(draft.source).filter(([, source]) => source.action === 'translate' || source.reason === 'decoration').map(([id, source]) => ({
      id, text: source.text, keep: source.reason === 'decoration', by: draft.decor?.[id]?.by ?? null, reason: draft.decor?.[id]?.reason ?? '',
    })),
  }
}

export function indexData(pages, createdAt, trial = null) {
  const byLanguage = LANGUAGE_CODES.map(code => ({
    code, name: languageName(code), ...sumStats(pages.filter(page => page.languages[code]).map(page => page.languages[code].stats)),
    templates: pages.filter(page => page.languages[code]).length,
  }))
  return {
    createdAt,
    trial,
    languages: byLanguage,
    templates: pages.map(page => ({
      id: page.id, category: page.category, zip: page.zip, image: page.image, sensitive: page.sensitive,
      models: page.models,
      decor: page.decor.filter(item => item.keep).length,
      done: LANGUAGE_CODES.length - page.notTranslated.length, total: LANGUAGE_CODES.length,
      ...sumStats(Object.values(page.languages).map(language => language.stats)),
    })),
  }
}

export { languageName, RTL }

export function renderPage({ title, script, data, root }) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  const safeTitle = title.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char])
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<link rel="stylesheet" href="${root}assets/report.css">
</head>
<body>
<script id="data" type="application/json">${json}</script>
<script src="${root}assets/common.js"></script>
<script src="${root}assets/${script}"></script>
</body>
</html>
`
}
