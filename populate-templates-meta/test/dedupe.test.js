import test from 'node:test'
import assert from 'node:assert/strict'
import { QuotaExhaustedError } from '../lib/gemini.js'
import { RENAME_BATCH_SIZE, collectDuplicates, colorFallbackName, dedupeNames, parseRenames } from '../lib/dedupe.js'

let counter = 0

function record(name, { category = 'Clean', colors = ['blue'], diagnostics = {}, zip } = {}) {
  counter++
  return {
    kind: 'generate',
    collectionKey: category,
    collectionTitle: category,
    zip: zip ?? `z${String(counter).padStart(3, '0')}.zip`,
    base: { displayName: name, colors, orientation: 'portrait', tags: ['a', 'b'], searchContent: ['Clean Today'] },
    translations: {
      es: { displayName: `${name} (es)`, category: 'Limpieza', tags: [], searchContent: [] },
      ja: { displayName: `${name} (ja)`, category: '清掃', tags: [], searchContent: [] },
    },
    diagnostics: { missingLanguages: [], ...diagnostics },
  }
}

const LANGUAGES = ['es', 'ja']

function renameWith(handler) {
  const calls = []
  const rename = async ({ plan, batch, languages }) => {
    calls.push({ category: plan.categoryKey, ids: batch.length, taken: plan.taken })
    return handler({ plan, batch, languages, call: calls.length })
  }
  return { rename, calls }
}

const renamesFor = (batch, nameOf) => ({
  renames: batch.map((item, index) => ({
    id: index + 1,
    displayName: nameOf(item, index),
    translations: { es: `${nameOf(item, index)} es`, ja: `${nameOf(item, index)} ja` },
  })),
})

test('only categories with a repeated name are planned, the first template keeps its name', () => {
  const a = record('Home Cleaning Promo', { zip: 'a.zip' })
  const b = record('home cleaning promo', { zip: 'b.zip' })
  const c = record('Window Flyer', { zip: 'c.zip' })
  const other = record('Home Cleaning Promo', { category: 'Sale', zip: 'd.zip' })
  const plans = collectDuplicates({ records: [b, a, c, other] })

  assert.equal(plans.length, 1)
  assert.equal(plans[0].categoryKey, 'Clean')
  assert.deepEqual(plans[0].targets, [b])
  assert.deepEqual([...plans[0].taken].sort(), ['Home Cleaning Promo', 'Window Flyer'])
})

test('a name that is already published for another template counts as taken', () => {
  const fresh = record('Blue Wavy Cleaning', { zip: 'new.zip' })
  const published = new Map([['Clean', [{ zip: 'old.zip', name: 'blue wavy cleaning' }, { zip: 'new.zip', name: 'Blue Wavy Cleaning' }]]])
  const plans = collectDuplicates({ records: [fresh], publishedNames: published })
  assert.deepEqual(plans[0].targets, [fresh])

  const regenerated = collectDuplicates({
    records: [fresh],
    publishedNames: new Map([['Clean', [{ zip: 'new.zip', name: 'Blue Wavy Cleaning' }]]]),
  })
  assert.deepEqual(regenerated, [])
})

test('templates that already went through a rename are never asked again', () => {
  const first = record('Same Name', { zip: 'a.zip' })
  const tried = record('Same Name', { zip: 'b.zip', diagnostics: { dedupeAttempted: true } })
  const fresh = record('Same Name', { zip: 'c.zip' })
  assert.deepEqual(collectDuplicates({ records: [first, tried, fresh] })[0].targets, [fresh])
  assert.deepEqual(collectDuplicates({ records: [first, tried] }), [])
})

test('records without base metadata are ignored', () => {
  const patch = { kind: 'patch', collectionKey: 'Clean', collectionTitle: 'Clean', zip: 'p.zip', translations: {} }
  assert.deepEqual(collectDuplicates({ records: [patch, record('Only One')] }), [])
})

test('parseRenames keeps valid, new and unique names with their translations', () => {
  const batch = [record('X'), record('Y'), record('Z')]
  const taken = new Set(['x', 'y', 'z', 'blue x'])
  const accepted = parseRenames({
    renames: [
      { id: 1, displayName: ' Fresh   X ', translations: { es: 'X fresco', ja: { displayName: 'X 新鮮' }, fr: 'ignored', de: '' } },
      { id: 2, displayName: 'Blue X' },
      { id: 3, displayName: 'fresh x' },
      { id: 9, displayName: 'Out Of Range' },
      { id: 1, displayName: 'Duplicate Id' },
      { id: 'x', displayName: 'Bad Id' },
      null,
    ],
  }, batch, taken, LANGUAGES)

  assert.deepEqual([...accepted.keys()], [0])
  assert.deepEqual(accepted.get(0), { displayName: 'Fresh X', translations: { es: 'X fresco', ja: 'X 新鮮' } })
  assert.deepEqual([...parseRenames('nonsense', batch, taken, LANGUAGES).keys()], [])
})

test('the colour fallback prefixes the first colour once and never invents numbers', () => {
  const taken = new Set(['home cleaning promo'])
  assert.equal(colorFallbackName(record('Home Cleaning Promo', { colors: ['green'] }), taken), 'Green Home Cleaning Promo')
  assert.equal(colorFallbackName(record('Blue Cleaning Promo', { colors: ['blue'] }), taken), null)
  assert.equal(colorFallbackName(record('Cleaning Promo', { colors: [] }), taken), null)
  assert.equal(colorFallbackName(record('Home Cleaning Promo', { colors: ['green'] }), new Set(['green home cleaning promo'])), null)
})

test('one request per category renames the duplicates, translations included', async () => {
  const a = record('Home Cleaning Promo', { zip: 'a.zip' })
  const b = record('Home Cleaning Promo', { zip: 'b.zip' })
  const c = record('Home Cleaning Promo', { zip: 'c.zip' })
  const d = record('Window Flyer', { zip: 'd.zip' })
  const sale1 = record('Big Sale', { category: 'Sale', zip: 's1.zip' })
  const sale2 = record('Big Sale', { category: 'Sale', zip: 's2.zip' })
  const { rename, calls } = renameWith(({ batch }) => renamesFor(batch, (_, index) => `Fresh Name ${['One', 'Two'][index]}`))

  const summary = await dedupeNames({ records: [a, b, c, d, sale1, sale2], languages: LANGUAGES, rename })

  assert.equal(summary.requests, 2)
  assert.equal(calls.length, 2)
  assert.deepEqual(summary, { requests: 2, renamed: 3, fallback: 0, unresolved: 0, stoppedByQuota: false })
  assert.equal(a.base.displayName, 'Home Cleaning Promo')
  assert.equal(b.base.displayName, 'Fresh Name One')
  assert.equal(c.base.displayName, 'Fresh Name Two')
  assert.equal(b.translations.es.displayName, 'Fresh Name One es')
  assert.equal(b.translations.ja.displayName, 'Fresh Name One ja')
  assert.equal(sale2.base.displayName, 'Fresh Name One')
  assert.equal(d.base.displayName, 'Window Flyer')
  assert.equal(b.diagnostics.renamedFrom, 'Home Cleaning Promo')
  assert.equal(b.diagnostics.dedupeAttempted, true)
  assert.equal('dedupeAttempted' in a.diagnostics, false)
})

test('a name the model repeats falls back to the colour, and a second run never asks again', async () => {
  const a = record('Home Cleaning Promo', { zip: 'a.zip', colors: ['green'] })
  const b = record('Home Cleaning Promo', { zip: 'b.zip', colors: ['green'] })
  const c = record('Home Cleaning Promo', { zip: 'c.zip', colors: ['green'] })
  const { rename, calls } = renameWith(({ batch }) => renamesFor(batch, () => 'Home Cleaning Promo'))

  const first = await dedupeNames({ records: [a, b, c], languages: LANGUAGES, rename })
  assert.deepEqual(first, { requests: 1, renamed: 0, fallback: 1, unresolved: 1, stoppedByQuota: false })
  assert.equal(b.base.displayName, 'Green Home Cleaning Promo')
  assert.equal(c.base.displayName, 'Home Cleaning Promo')
  assert.equal(b.translations.es.displayName, 'Home Cleaning Promo (es)')
  assert.ok(!/\d/.test(b.base.displayName))

  const second = await dedupeNames({ records: [a, b, c], languages: LANGUAGES, rename })
  assert.equal(second.requests, 0)
  assert.equal(calls.length, 1)
})

test('a failed request falls back to the colour without stopping the run', async () => {
  const warnings = []
  const a = record('Same', { zip: 'a.zip' })
  const b = record('Same', { zip: 'b.zip', colors: ['red'] })
  const { rename } = renameWith(() => { throw new Error('boom') })
  const summary = await dedupeNames({ records: [a, b], languages: LANGUAGES, rename, log: message => warnings.push(message) })

  assert.equal(b.base.displayName, 'Red Same')
  assert.equal(summary.fallback, 1)
  assert.match(warnings[0], /\[Clean\] renaming failed: boom/)
})

test('hitting the daily quota stops renaming and leaves the templates to try again later', async () => {
  const a = record('Same', { zip: 'a.zip' })
  const b = record('Same', { zip: 'b.zip' })
  const { rename } = renameWith(() => { throw new QuotaExhaustedError(['m1']) })
  const summary = await dedupeNames({ records: [a, b], languages: LANGUAGES, rename })

  assert.equal(summary.stoppedByQuota, true)
  assert.equal(b.base.displayName, 'Same')
  assert.equal('dedupeAttempted' in b.diagnostics, false)
  assert.equal(collectDuplicates({ records: [a, b] })[0].targets.length, 1)
})

test('large groups are split into batches of the safe size and every name ends up unique', async () => {
  const records = Array.from({ length: RENAME_BATCH_SIZE * 2 + 1 }, (_, index) => record('Same', { zip: `z${String(index).padStart(3, '0')}.zip` }))
  const { rename, calls } = renameWith(({ batch, call }) => renamesFor(batch, (_, index) => `Name ${call}-${index}`))
  const summary = await dedupeNames({ records, languages: LANGUAGES, rename })

  assert.deepEqual(calls.map(call => call.ids), [RENAME_BATCH_SIZE, RENAME_BATCH_SIZE])
  assert.equal(calls[1].taken.length, calls[0].taken.length)
  assert.equal(summary.requests, 2)
  assert.equal(summary.renamed, RENAME_BATCH_SIZE * 2)
  const names = records.map(item => item.base.displayName.toLowerCase())
  assert.equal(new Set(names).size, names.length)
})
