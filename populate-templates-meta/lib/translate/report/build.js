import { modelsOf, translatorsOf } from '../models.js'
import { doubtedPhrases, isDoubted, isUnchecked, readPhrases } from '../brief.js'
import { hashText } from '../context.js'
import { echoOf } from '../echo.js'
import { LANGUAGE_CODES } from '../languages.js'
import { DEFAULT_FONT } from '../fonts.js'
import { describeIssue, FIXES, ISSUES, unstack } from '../verify.js'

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
    suspicious: layers.filter(isDoubted).length + doubts,
    edited: layers.filter(layer => layer.edited).length,
    fontSame: changed('same'),
    fontPack: changed('pack'),
    fontDefault: changed('default'),
  }
}

/** The errors that block publishing, one item per text and reason, with the languages that have it. */
export function blockedTexts(draft) {
  const found = new Map()
  for (const language of LANGUAGE_CODES) {
    for (const { layer, level, code, detail } of draft.languages[language]?.issues ?? []) {
      if (level !== 'error') continue
      const key = `${layer} ${code}`
      const item = found.get(key) ?? found.set(key, { layer, text: draft.source[layer]?.text ?? '', reason: ISSUES[code], fix: FIXES[code] ?? '', languages: [] }).get(key)
      item.languages.push({ code: language, detail: detail ?? '' })
    }
  }
  return [...found.values()]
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
      .filter(id => !echoOf(draft, id) && (entry.layers[id] || entry.issues.some(issue => issue.layer === id)))
      .map(id => {
        const layer = entry.layers[id]
        const change = entry.fontChanges.find(item => item.layers.includes(id))
        return {
          id,
          text: layer ? (draft.source[id].stacked ? unstack(layer.text) : layer.text) : '',
          shown: layer?.text ?? '',
          font: layer?.font ?? draft.source[id].fontName,
          back: layer?.review?.back ?? '',
          doubt: layer && isDoubted(layer) ? layer.review.issue || 'AI nghi có lỗi' : '',
          reused: layer?.edited ? '' : layer?.reused ?? '',
          state: layer?.edited ? 'edited' : layer && !isUnchecked(layer) ? 'reviewed' : 'unreviewed',
          errors: entry.issues.filter(issue => issue.layer === id && issue.level === 'error').map(describeIssue),
          warnings: entry.issues.filter(issue => issue.layer === id && issue.level === 'warning').map(describeIssue),
          ...(change ? { change: { from: change.from, level: fontLevel(change), reason: change.reason, missing: change.missing, pack: change.pack } } : {}),
        }
      })
    languages[code] = { name: languageName(code), rtl: RTL.includes(code), checked: Boolean(entry.checked), models: modelsOf(entry), rows, stats: languageStats(entry, doubtedPhrases(draft, code).length), phrases: readPhrases(draft, code).map(({ layers, review }) => ({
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
    blocked: blockedTexts(draft),
    source: draft.source,
    shadowed: Object.keys(draft.source).map(id => echoOf(draft, id)).filter(Boolean),
    fonts: Object.fromEntries(used.filter(name => fontFiles[name]).map(name => [name, fontFiles[name]])),
    fontsMissing: used.filter(name => !fontFiles[name]),
    languages,
    notTranslated: LANGUAGE_CODES.filter(code => !draft.languages[code] || draft.languages[code].issues.some(issue => issue.code === 'missing')),
    failures: draft.failures,
    models: translatorsOf(draft),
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
      blocked: page.blocked.map(({ text, reason, languages }) => ({ text, reason, languages: languages.map(({ code }) => code) })),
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
