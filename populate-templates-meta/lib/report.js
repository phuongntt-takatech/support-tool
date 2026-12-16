import { findRecordsProblems } from './validate.js'

export const THRESHOLDS = {
  dominantShare: 0.6,
  emptySearchShare: 0.3,
  sameAsEnglishShare: 0.1,
  supplementShare: 0.25,
  fewTags: 4,
}

const SCRIPT_CHECKS = {
  ja: /[぀-ヿ一-鿿]/,
  ko: /[ᄀ-ᇿ가-힯]/,
  'zh-Hans': /[一-鿿]/,
  ar: /[؀-ۿ]/,
  fa: /[؀-ۿ]/,
  th: /[฀-๿]/,
  ru: /[Ѐ-ӿ]/,
  uk: /[Ѐ-ӿ]/,
  hi: /[ऀ-ॿ]/,
  bn: /[ঀ-৿]/,
  am: /[ሀ-፿]/,
}

const SWATCHES = {
  pink: '#fab8c7',
  red: '#dc3232',
  orange: '#fa9933',
  yellow: '#fcd94d',
  green: '#4abf6b',
  blue: '#4d8ced',
  purple: '#8c66e0',
  brown: '#8b5a2b',
  gray: '#808080',
  black: '#141414',
  white: '#ffffff',
}

const MAX_LISTED_PROBLEMS = 10
export const MAX_FLAGGED_TILES = 200

export function analyzeDraft(draft, { sampleSize = 30, random = Math.random } = {}) {
  const records = draft.records ?? []
  const generated = records.filter(record => record.base)
  const languages = draft.languages ?? []
  const recordFlags = new Map()
  const flag = (record, name) => {
    if (!recordFlags.has(record)) recordFlags.set(record, [])
    recordFlags.get(record).push(name)
  }

  const distributions = { colors: {}, firstColor: {}, styles: {}, orientation: {} }
  const models = {}
  const modelsByCategory = new Map()
  const names = new Map()
  const searchStats = { droppedLines: 0, invalid: 0, displayFallbacks: 0, empty: 0 }
  const supplement = { supplemented: 0 }
  const coverage = Object.fromEntries(languages.map(language => [language, { have: 0, total: generated.length }]))
  const scriptIssues = {}
  const sameAsEnglish = {}

  for (const record of generated) {
    const { base } = record
    for (const color of base.colors ?? []) count(distributions.colors, color)
    if (base.colors?.length) count(distributions.firstColor, base.colors[0])
    for (const style of base.styles ?? []) count(distributions.styles, style)
    count(distributions.orientation, base.orientation ?? 'unknown')
    count(models, modelOf(record) || 'unknown')
    addToSet(modelsByCategory, record.collectionKey, modelOf(record) || 'unknown')

    const nameKey = `${record.collectionKey}|${(base.displayName ?? '').trim().toLowerCase()}`
    if (!names.has(nameKey)) names.set(nameKey, [])
    names.get(nameKey).push(record)

    if (!base.tags?.length) flag(record, 'no-tags')
    else if (base.tags.length < THRESHOLDS.fewTags) flag(record, 'few-tags')
    if (!base.styles?.length) flag(record, 'no-styles')
    if (!base.searchContent?.length) {
      searchStats.empty++
      flag(record, 'no-search-content')
    }

    const diagnostics = record.diagnostics ?? {}
    searchStats.droppedLines += diagnostics.droppedLines ?? 0
    searchStats.invalid += diagnostics.invalidSearchContent ?? 0
    searchStats.displayFallbacks += diagnostics.displayFallbacks ?? 0
    if (diagnostics.invalidSearchContent > 0) flag(record, 'invalid-search-ids')
    if (diagnostics.displayFallbacks > 0) flag(record, 'display-fallback')
    if (diagnostics.supplemented?.length) supplement.supplemented++

    const missing = languages.filter(language => !record.translations?.[language])
    for (const language of languages) if (record.translations?.[language]) coverage[language].have++
    if (missing.length) flag(record, `missing-translations:${missing.join(',')}`)
  }

  for (const [key, group] of names) {
    if (group.length > 1 && key.split('|')[1]) for (const record of group) flag(record, 'duplicate-name')
  }

  for (const record of records) {
    for (const [language, block] of Object.entries(record.translations ?? {})) {
      const script = SCRIPT_CHECKS[language]
      if (script) {
        if (!script.test(block.displayName ?? '')) {
          count(scriptIssues, language)
          flag(record, `wrong-script:${language}`)
        }
      } else if (record.base && sameWords(block.displayName, record.base.displayName)) {
        count(sameAsEnglish, language)
        flag(record, `same-as-english:${language}`)
      }
    }
  }

  const mixedCategories = [...modelsByCategory]
    .filter(([, set]) => set.size > 1)
    .map(([key, set]) => ({ category: key, models: [...set] }))

  const analysis = {
    records,
    draft: {
      target: draft.sourceTarget,
      complete: draft.complete === true,
      records: records.length,
      generated: generated.length,
      failures: (draft.failures ?? []).length,
      languages,
      models: draft.models ?? [],
      generatedAt: draft.generatedAt,
    },
    problems: findRecordsProblems(records),
    distributions,
    models,
    mixedCategories,
    coverage,
    scriptIssues,
    sameAsEnglish,
    searchStats,
    supplement,
    duplicateNames: [...names.values()].filter(group => group.length > 1).length,
    recordFlags: records.filter(record => recordFlags.has(record)).map(record => ({ record, flags: recordFlags.get(record) })),
    sample: pickSample(records, sampleSize, random),
    flagsByRecord: recordFlags,
  }
  analysis.warnings = buildWarnings(analysis)
  return analysis
}

function buildWarnings(analysis) {
  const warnings = []
  const { draft, distributions, searchStats, supplement } = analysis
  const total = draft.generated

  if (draft.failures) warnings.push(`${draft.failures} template(s) failed and are not in the draft.`)
  if (!draft.complete) warnings.push('The draft is unfinished; continue it with generate --resume before publishing.')

  if (total) {
    for (const [style, n] of Object.entries(distributions.styles)) {
      if (n / total > THRESHOLDS.dominantShare) warnings.push(`Style "${style}" is on ${percent(n, total)} of the templates; the model may be assigning styles lazily.`)
    }
    const white = distributions.firstColor.white ?? 0
    if (white / total > THRESHOLDS.dominantShare) warnings.push(`"white" is the first colour of ${percent(white, total)} of the templates; check the colour thresholds.`)
    if (searchStats.empty / total > THRESHOLDS.emptySearchShare) warnings.push(`${percent(searchStats.empty, total)} of the templates have no searchContent.`)
    if (supplement.supplemented / total > THRESHOLDS.supplementShare) {
      warnings.push(`${percent(supplement.supplemented, total)} of the templates needed a translation supplement; consider translating in smaller batches.`)
    }
  }

  const missingRecords = analysis.recordFlags.filter(item => item.flags.some(name => name.startsWith('missing-translations'))).length
  if (missingRecords) warnings.push(`${missingRecords} template(s) lack some translations; run generate again after publishing to fill them.`)

  for (const [language, n] of Object.entries(analysis.scriptIssues)) {
    warnings.push(`${n} ${language} translation(s) do not contain ${language} characters (probably untranslated).`)
  }
  for (const [language, n] of Object.entries(analysis.sameAsEnglish)) {
    const translated = analysis.coverage[language]?.have || n
    if (n / translated > THRESHOLDS.sameAsEnglishShare) warnings.push(`${n} ${language} name(s) are identical to the English name (${percent(n, translated)}).`)
  }
  if (analysis.duplicateNames) warnings.push(`${analysis.duplicateNames} display name(s) are used by more than one template in the same category.`)
  for (const item of analysis.mixedCategories) warnings.push(`Category "${item.category}" mixes models: ${item.models.join(', ')}.`)
  return warnings
}

export function renderConsole(analysis) {
  const { draft } = analysis
  const lines = []
  lines.push(`Report for the ${String(draft.target).toUpperCase()} draft: ${draft.records} records (${draft.generated} with base metadata), ${draft.failures} failures, ${draft.complete ? 'complete' : 'UNFINISHED'}`)

  lines.push('', `ERRORS (${analysis.problems.length}) - these block publishing`)
  if (!analysis.problems.length) lines.push('  none')
  for (const problem of analysis.problems.slice(0, MAX_LISTED_PROBLEMS)) lines.push(`  - ${problem}`)
  if (analysis.problems.length > MAX_LISTED_PROBLEMS) lines.push(`  ... and ${analysis.problems.length - MAX_LISTED_PROBLEMS} more`)

  lines.push('', `WARNINGS (${analysis.warnings.length})`)
  if (!analysis.warnings.length) lines.push('  none')
  for (const warning of analysis.warnings) lines.push(`  - ${warning}`)

  const total = draft.generated
  lines.push('', 'Distribution (templates with base metadata)')
  const row = (label, counts) => `  ${`${label}:`.padEnd(14)}${formatCounts(counts, total)}`
  lines.push(row('colours', analysis.distributions.colors))
  lines.push(row('first colour', analysis.distributions.firstColor))
  lines.push(row('styles', analysis.distributions.styles))
  lines.push(row('orientation', analysis.distributions.orientation))
  lines.push(row('models', analysis.models))

  lines.push('', 'Translation coverage')
  for (const [language, entry] of Object.entries(analysis.coverage)) lines.push(`  ${language}: ${entry.have}/${entry.total}`)

  const { searchStats, supplement } = analysis
  lines.push('', 'searchContent')
  lines.push(`  lines dropped as placeholders: ${searchStats.droppedLines}; invalid ids from the model: ${searchStats.invalid}; display text replaced by the fallback: ${searchStats.displayFallbacks}; templates without searchContent: ${searchStats.empty}`)
  lines.push(`  templates that needed a translation supplement: ${supplement.supplemented}`)

  const flagCounts = {}
  for (const { flags } of analysis.recordFlags) for (const name of flags) count(flagCounts, name.split(':')[0])
  lines.push('', `Flagged records: ${analysis.recordFlags.length}`)
  for (const [name, n] of Object.entries(flagCounts).sort((a, b) => b[1] - a[1])) lines.push(`  ${name}: ${n}`)
  return lines.join('\n')
}

export function renderCsv(analysis) {
  const header = ['category', 'zip', 'kind', 'displayName', 'colors', 'styles', 'orientation', 'tags', 'searchContent', 'model', 'languages', 'flags']
  const rows = [header]
  for (const record of analysis.records) {
    const base = record.base ?? {}
    rows.push([
      record.collectionTitle,
      record.zip,
      record.kind,
      base.displayName ?? '',
      (base.colors ?? []).join(' | '),
      (base.styles ?? []).join(' | '),
      base.orientation ?? '',
      (base.tags ?? []).join(' | '),
      (base.searchContent ?? []).join(' | '),
      modelOf(record),
      Object.keys(record.translations ?? {}).join(' '),
      (analysis.flagsByRecord.get(record) ?? []).join(' '),
    ])
  }
  return `﻿${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

export function renderHtml(analysis, { previewUrl = () => null } = {}) {
  const flagged = analysis.recordFlags.slice(0, MAX_FLAGGED_TILES)
  const sections = [
    section(`Flagged templates (${analysis.recordFlags.length}${analysis.recordFlags.length > flagged.length ? `, first ${flagged.length} shown` : ''})`, flagged.map(item => tile(item.record, item.flags, previewUrl))),
    section(`Random sample (${analysis.sample.length})`, analysis.sample.map(record => tile(record, analysis.flagsByRecord.get(record) ?? [], previewUrl))),
  ]
  const warnings = analysis.warnings.map(warning => `<li>${escapeHtml(warning)}</li>`).join('')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Metadata report</title>
<style>
:root { color-scheme: light dark; --bg: #ffffff; --fg: #1a1a1a; --muted: #6b6b6b; --card: #f3f3f3; --flag: #b3261e; }
@media (prefers-color-scheme: dark) { :root { --bg: #161616; --fg: #ececec; --muted: #9a9a9a; --card: #242424; --flag: #ff8a80; } }
body { margin: 0; padding: 16px; background: var(--bg); color: var(--fg); font: 14px/1.4 system-ui, sans-serif; }
h1 { font-size: 20px; } h2 { font-size: 16px; margin-top: 28px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; }
.tile { background: var(--card); border-radius: 8px; padding: 8px; overflow-wrap: anywhere; }
.tile img { width: 100%; height: 240px; object-fit: contain; background: #3a3a3a; border-radius: 4px; }
.missing { height: 240px; display: flex; align-items: center; justify-content: center; background: #3a3a3a; color: #bbb; border-radius: 4px; }
.swatches { display: flex; gap: 4px; margin: 6px 0; } .swatches span { width: 22px; height: 14px; border-radius: 3px; border: 1px solid #8888; }
.meta { color: var(--muted); font-size: 12px; } .row { margin-top: 6px; font-size: 12px; } .row b { display: block; color: var(--muted); font-size: 10px; text-transform: uppercase; letter-spacing: .04em; } .flags { color: var(--flag); font-size: 12px; margin-top: 4px; }
</style>
</head>
<body>
<h1>Metadata report: ${escapeHtml(String(analysis.draft.target))}</h1>
<p>${analysis.draft.records} records, ${analysis.draft.failures} failures. ${analysis.problems.length} errors, ${analysis.warnings.length} warnings.</p>
<ul>${warnings}</ul>
${sections.join('\n')}
</body>
</html>
`
}

function modelOf(record) {
  return record.diagnostics?.model ?? record.base?.model ?? ''
}

function section(title, tiles) {
  return `<h2>${escapeHtml(title)}</h2>\n<div class="grid">\n${tiles.join('\n')}\n</div>`
}

function tile(record, flags, previewUrl) {
  const base = record.base ?? {}
  const url = previewUrl(record)
  const image = url
    ? `<img src="${escapeHtml(url)}" alt="" loading="lazy">`
    : '<div class="missing">no preview</div>'
  const colors = base.colors ?? []
  const swatches = colors.map(color => `<span title="${escapeHtml(color)}" style="background:${SWATCHES[color] ?? '#000'}"></span>`).join('')
  return `<div class="tile">${image}
<div><strong>${escapeHtml(base.displayName ?? record.zip)}</strong></div>
<div class="meta">${escapeHtml(record.collectionTitle)} / ${escapeHtml(record.zip)}</div>
<div class="row"><b>colors</b><div class="swatches">${swatches}</div>${escapeHtml(valueOf(colors, ', '))}</div>
<div class="row"><b>styles</b>${escapeHtml(valueOf(base.styles, ', '))}</div>
<div class="row"><b>orientation</b>${escapeHtml(base.orientation ?? '(none)')}</div>
<div class="row"><b>tags</b>${escapeHtml(valueOf(base.tags, ', '))}</div>
<div class="row"><b>searchContent</b>${escapeHtml(valueOf(base.searchContent, ' | '))}</div>
${flags.length ? `<div class="flags">${escapeHtml(flags.join(', '))}</div>` : ''}
</div>`
}

function valueOf(list, separator) {
  return Array.isArray(list) && list.length ? list.join(separator) : '(none)'
}

function pickSample(records, size, random) {
  const pool = [...records]
  const picked = []
  while (picked.length < size && pool.length) {
    picked.push(pool.splice(Math.floor(random() * pool.length), 1)[0])
  }
  return picked
}

function csvCell(value) {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

function count(target, key) {
  target[key] = (target[key] ?? 0) + 1
}

function addToSet(map, key, value) {
  if (!map.has(key)) map.set(key, new Set())
  map.get(key).add(value)
}

function percent(part, total) {
  return `${Math.round((part / total) * 100)}%`
}

function formatCounts(counts, total) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1])
  return entries.length ? entries.map(([name, n]) => `${name} ${n} (${percent(n, total || 1)})`).join(', ') : 'none'
}

function sameWords(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase()
}
