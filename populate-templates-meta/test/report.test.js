import test from 'node:test'
import assert from 'node:assert/strict'
import { THRESHOLDS, analyzeDraft, renderConsole, renderCsv, renderHtml } from '../lib/report.js'

let counter = 0

function record({ category = 'Birthday', name, base = {}, translations, diagnostics, kind = 'generate', model = 'm1' } = {}) {
  counter++
  const zip = `t${counter}.zip`
  return {
    kind,
    collectionKey: category,
    collectionTitle: category,
    zip,
    encodedZip: `t${counter}_zip`,
    base: {
      zip,
      displayName: name ?? `Name ${counter}`,
      category,
      colors: ['blue'],
      styles: [['modern', 'playful', 'bold', 'vintage'][counter % 4]],
      orientation: 'portrait',
      tags: ['a', 'b', 'c', 'd', 'e', 'f'],
      searchContent: ['Happy Birthday'],
      schemaVersion: 1,
      generatedAt: '2026-10-22T10:00:00.000Z',
      ...base,
    },
    translations: translations ?? {
      es: { displayName: 'Nombre distinto', category: 'x', tags: [], searchContent: [] },
      ja: { displayName: 'パーティー', category: 'x', tags: [], searchContent: [] },
    },
    diagnostics: diagnostics ?? { droppedLines: 1, invalidSearchContent: 0, displayFallbacks: 0, missingLanguages: [], supplemented: [], model, promptVersion: '1' },
  }
}

function draft(records, overrides = {}) {
  return {
    formatVersion: 3,
    complete: true,
    sourceTarget: 'debug',
    generatedAt: '2026-10-22T10:00:00.000Z',
    languages: ['es', 'ja'],
    models: ['m1'],
    records,
    failures: [],
    ...overrides,
  }
}

const never = () => 0

function flagsOf(analysis, subject) {
  return analysis.flagsByRecord.get(subject) ?? []
}

test('a healthy draft produces no flags, errors or warnings', () => {
  const analysis = analyzeDraft(draft([record(), record(), record(), record()]), { random: never })
  assert.deepEqual(analysis.recordFlags, [])
  assert.deepEqual(analysis.problems, [])
  assert.deepEqual(analysis.warnings, [])
  assert.deepEqual(analysis.coverage, { es: { have: 4, total: 4 }, ja: { have: 4, total: 4 } })
})

test('records are flagged for empty tags, few tags, no styles and no search content', () => {
  const noTags = record({ base: { tags: [] } })
  const fewTags = record({ base: { tags: ['a', 'b'] } })
  const bare = record({ base: { styles: [], searchContent: [] } })
  const analysis = analyzeDraft(draft([noTags, fewTags, bare, record()]), { random: never })

  assert.deepEqual(flagsOf(analysis, noTags), ['no-tags'])
  assert.deepEqual(flagsOf(analysis, fewTags), ['few-tags'])
  assert.deepEqual(flagsOf(analysis, bare), ['no-styles', 'no-search-content'])
  assert.equal(analysis.searchStats.empty, 1)
})

test('missing translations lower the coverage and flag the record', () => {
  const partial = record({ translations: { es: { displayName: 'Nombre', category: '', tags: [], searchContent: [] } } })
  const analysis = analyzeDraft(draft([partial, record()]), { random: never })
  assert.deepEqual(flagsOf(analysis, partial), ['missing-translations:ja'])
  assert.deepEqual(analysis.coverage.ja, { have: 1, total: 2 })
  assert.ok(analysis.warnings.some(warning => /lack some translations/.test(warning)))
})

test('translations are checked for the expected script or for being the English text', () => {
  const romanizedJapanese = record({
    translations: { ja: { displayName: 'Pati', category: '', tags: [], searchContent: [] }, es: { displayName: 'Nombre', category: '', tags: [], searchContent: [] } },
  })
  const untranslatedSpanish = record({
    name: 'Festive Party',
    translations: { es: { displayName: 'festive party', category: '', tags: [], searchContent: [] }, ja: { displayName: '祝賀', category: '', tags: [], searchContent: [] } },
  })
  const analysis = analyzeDraft(draft([romanizedJapanese, untranslatedSpanish]), { random: never })

  assert.deepEqual(flagsOf(analysis, romanizedJapanese), ['wrong-script:ja'])
  assert.deepEqual(flagsOf(analysis, untranslatedSpanish), ['same-as-english:es'])
  assert.equal(analysis.scriptIssues.ja, 1)
  assert.equal(analysis.sameAsEnglish.es, 1)
  assert.ok(analysis.warnings.some(warning => /ja translation.* do not contain ja characters/.test(warning)))
  assert.ok(analysis.warnings.some(warning => /es name.* identical to the English name/.test(warning)))
})

test('every right-to-left, Indic and Cyrillic language has a script check', () => {
  const samples = { ar: 'حفل', fa: 'جشن', th: 'งานเลี้ยง', ru: 'Праздник', uk: 'Свято', hi: 'उत्सव', bn: 'উৎসব', am: 'በዓል', ko: '파티', 'zh-Hans': '派对' }
  for (const [language, text] of Object.entries(samples)) {
    const good = record({ translations: { [language]: { displayName: text, category: '', tags: [], searchContent: [] } } })
    const bad = record({ translations: { [language]: { displayName: 'Party', category: '', tags: [], searchContent: [] } } })
    const analysis = analyzeDraft(draft([good, bad], { languages: [language] }), { random: never })
    assert.deepEqual(flagsOf(analysis, good), [], language)
    assert.deepEqual(flagsOf(analysis, bad), [`wrong-script:${language}`], language)
  }
})

test('duplicate display names are only flagged inside the same category', () => {
  const a = record({ category: 'Wedding', name: 'Floral Invitation' })
  const b = record({ category: 'Wedding', name: 'floral invitation' })
  const c = record({ category: 'Birthday', name: 'Floral Invitation' })
  const analysis = analyzeDraft(draft([a, b, c]), { random: never })
  assert.deepEqual(flagsOf(analysis, a), ['duplicate-name'])
  assert.deepEqual(flagsOf(analysis, b), ['duplicate-name'])
  assert.deepEqual(flagsOf(analysis, c), [])
  assert.equal(analysis.duplicateNames, 1)
})

test('lazy style and white-first distributions raise warnings', () => {
  const many = Array.from({ length: 10 }, () => record({ base: { styles: ['modern'], colors: ['white', 'red'] } }))
  const analysis = analyzeDraft(draft(many), { random: never })
  assert.ok(analysis.warnings.some(warning => /Style "modern" is on 100%/.test(warning)))
  assert.ok(analysis.warnings.some(warning => /"white" is the first colour of 100%/.test(warning)))
  assert.equal(THRESHOLDS.dominantShare, 0.6)
})

test('many empty searchContent lists and supplements raise warnings', () => {
  const records = Array.from({ length: 4 }, () => record({
    base: { searchContent: [] },
    diagnostics: { droppedLines: 0, invalidSearchContent: 0, displayFallbacks: 0, missingLanguages: [], supplemented: ['ja'] },
  }))
  const analysis = analyzeDraft(draft(records), { random: never })
  assert.ok(analysis.warnings.some(warning => /have no searchContent/.test(warning)))
  assert.ok(analysis.warnings.some(warning => /translation supplement/.test(warning)))
  assert.equal(analysis.supplement.supplemented, 4)
})

test('search diagnostics are summed and flagged per record', () => {
  const noisy = record({ diagnostics: { droppedLines: 3, invalidSearchContent: 2, displayFallbacks: 1, missingLanguages: [], supplemented: [] } })
  const analysis = analyzeDraft(draft([noisy, record()]), { random: never })
  assert.deepEqual(analysis.searchStats, { droppedLines: 4, invalid: 2, displayFallbacks: 1, empty: 0 })
  assert.deepEqual(flagsOf(analysis, noisy), ['invalid-search-ids', 'display-fallback'])
})

test('models are counted and a category that mixes models is reported', () => {
  const analysis = analyzeDraft(draft([
    record({ category: 'Wedding', model: 'm1' }),
    record({ category: 'Wedding', model: 'm2' }),
    record({ category: 'Sale', model: 'm1' }),
  ]), { random: never })
  assert.deepEqual(analysis.models, { m1: 2, m2: 1 })
  assert.deepEqual(analysis.mixedCategories, [{ category: 'Wedding', models: ['m1', 'm2'] }])
  assert.ok(analysis.warnings.some(warning => /Category "Wedding" mixes models: m1, m2/.test(warning)))
})

test('failures, unfinished drafts and structural problems are reported', () => {
  const broken = record()
  broken.base.orientation = null
  const analysis = analyzeDraft(draft([broken], { complete: false, failures: [{ zip: 'x.zip' }] }), { random: never })
  assert.ok(analysis.problems.some(problem => /orientation/.test(problem)))
  assert.ok(analysis.warnings.some(warning => /1 template\(s\) failed/.test(warning)))
  assert.ok(analysis.warnings.some(warning => /unfinished/.test(warning)))
})

test('patch records are counted but do not distort the distributions', () => {
  const patch = { kind: 'patch', collectionKey: 'Birthday', collectionTitle: 'Birthday', zip: 'p.zip', encodedZip: 'p_zip', translations: { es: { displayName: 'Hola', category: '', tags: [], searchContent: [] } } }
  const analysis = analyzeDraft(draft([patch, record()]), { random: never })
  assert.equal(analysis.draft.records, 2)
  assert.equal(analysis.draft.generated, 1)
  assert.equal(analysis.distributions.orientation.portrait, 1)
})

test('the sample has the requested size, no repeats and follows the random source', () => {
  const records = Array.from({ length: 10 }, () => record())
  const analysis = analyzeDraft(draft(records), { sampleSize: 4, random: never })
  assert.deepEqual(analysis.sample, records.slice(0, 4))
  const all = analyzeDraft(draft(records), { sampleSize: 50, random: Math.random })
  assert.equal(new Set(all.sample).size, 10)
})

test('the console report lists errors, warnings, distributions and flag counts', () => {
  const analysis = analyzeDraft(draft([record({ base: { tags: [] } }), record()]), { random: never })
  const text = renderConsole(analysis)
  assert.match(text, /Report for the DEBUG draft: 2 records \(2 with base metadata\), 0 failures, complete/)
  assert.match(text, /ERRORS \(0\)/)
  assert.match(text, /WARNINGS \(0\)/)
  assert.match(text, /styles:\s+vintage 1 \(50%\), modern 1 \(50%\)/)
  assert.match(text, /first colour: blue 2 \(100%\)/)
  assert.match(text, /es: 2\/2/)
  assert.match(text, /Flagged records: 1\n\s+no-tags: 1/)
})

test('the CSV starts with a BOM, quotes special characters and lists every record with its flags', () => {
  const tricky = record({ name: 'Say "Hi", friends', base: { tags: [] } })
  const analysis = analyzeDraft(draft([tricky, record({ name: 'Đám Cưới' })]), { random: never })
  const csv = renderCsv(analysis)

  assert.ok(csv.startsWith('﻿category,zip,kind,displayName'))
  assert.ok(csv.endsWith('\r\n'))
  const lines = csv.slice(1).trimEnd().split('\r\n')
  assert.equal(lines.length, 3)
  assert.match(lines[1], /"Say ""Hi"", friends"/)
  assert.match(lines[1], /no-tags$/)
  assert.match(lines[2], /Đám Cưới/)
  assert.match(lines[2], /es ja,no-tags|es ja,$/)
})

test('the HTML escapes content, shows flagged records and the sample, and uses preview urls when known', () => {
  const risky = record({ name: '<script>alert(1)</script>', base: { tags: [] } })
  const analysis = analyzeDraft(draft([risky, record()]), { sampleSize: 2, random: never })
  const html = renderHtml(analysis, { previewUrl: item => (item === risky ? 'file:///previews/a.webp' : null) })

  assert.match(html, /^<!doctype html>/)
  assert.doesNotMatch(html, /<script>alert/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /Flagged templates \(1\)/)
  assert.match(html, /Random sample \(2\)/)
  assert.match(html, /src="file:\/\/\/previews\/a\.webp"/)
  assert.match(html, /no preview/)
  assert.match(html, /no-tags/)
})

test('every tile labels the fields it shows and marks empty ones', () => {
  const bare = record({ base: { tags: [], styles: [], searchContent: [] } })
  const html = renderHtml(analyzeDraft(draft([bare]), { sampleSize: 0, random: never }))
  for (const label of ['colors', 'styles', 'orientation', 'tags', 'searchContent']) {
    assert.match(html, new RegExp(`<b>${label}</b>`), label)
  }
  assert.match(html, /<b>styles<\/b>\(none\)/)
  assert.match(html, /<b>tags<\/b>\(none\)/)
  assert.match(html, /<b>searchContent<\/b>\(none\)/)
  assert.match(html, /<b>orientation<\/b>portrait/)
  assert.match(html, /blue<\/div>/)
})

test('the HTML caps the number of flagged tiles', () => {
  const records = Array.from({ length: 205 }, () => record({ base: { tags: [] } }))
  const html = renderHtml(analyzeDraft(draft(records), { sampleSize: 0, random: never }))
  assert.match(html, /Flagged templates \(205, first 200 shown\)/)
  assert.equal(html.split('class="tile"').length - 1, 200)
})

test('the model comes from the diagnostics, with the base metadata of older drafts as a fallback', () => {
  const current = record({ model: 'new-model' })
  const older = record({ base: { model: 'old-model' }, diagnostics: { droppedLines: 0 } })
  const analysis = analyzeDraft(draft([current, older]), { random: never })
  assert.deepEqual(analysis.models, { 'new-model': 1, 'old-model': 1 })
  assert.match(renderCsv(analysis), /new-model/)
})
