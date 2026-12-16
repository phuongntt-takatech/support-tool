import test from 'node:test'
import assert from 'node:assert/strict'
import { checkConsistency } from '../lib/check.js'

const categories = [
  { key: 'Wedding', title: 'Wedding', zips: ['a.zip', 'b.zip'] },
  { key: 'Vol_2 Sale', title: 'Vol.2 Sale', zips: ['c.d.zip'] },
]

const base = {
  Wedding: {
    a_zip: { zip: 'a.zip', category: 'Wedding' },
    b_zip: { zip: 'b.zip', category: 'Wedding' },
  },
  'Vol_2 Sale': {
    c_d_zip: { zip: 'c.d.zip', category: 'Vol.2 Sale' },
  },
}

test('a consistent tree and metadata report nothing wrong', () => {
  const result = checkConsistency({ categories, base, translations: {}, languages: ['es'] })
  assert.deepEqual(result.orphans, [])
  assert.deepEqual(result.missing, [])
  assert.equal(result.templates, 3)
  assert.equal(result.entries, 3)
})

test('templates without metadata are listed as missing', () => {
  const partial = { Wedding: { a_zip: base.Wedding.a_zip } }
  const result = checkConsistency({ categories, base: partial, languages: [] })
  assert.deepEqual(result.missing, [{ category: 'Wedding', zip: 'b.zip' }, { category: 'Vol.2 Sale', zip: 'c.d.zip' }])
})

test('metadata whose category or zip left the tree is an orphan', () => {
  const stale = {
    ...base,
    Wedding: { ...base.Wedding, old_zip: { zip: 'old.zip', category: 'Wedding' } },
    Gone: { x_zip: { zip: 'x.zip', category: 'Gone' } },
  }
  const result = checkConsistency({ categories, base: stale, languages: [] })
  assert.deepEqual(result.orphans.map(item => [item.categoryKey, item.entryKey, item.reason]), [
    ['Wedding', 'old_zip', 'zip is not in the tree'],
    ['Gone', 'x_zip', 'category is not in the tree'],
  ])
})

test('a category field that no longer matches the tree title is an orphan', () => {
  const renamed = { Wedding: { a_zip: { zip: 'a.zip', category: 'Weddings' } } }
  const result = checkConsistency({ categories: [categories[0]], base: renamed, languages: [] })
  assert.match(result.orphans[0].reason, /"Weddings" differs from the tree title "Wedding"/)
})

test('entries without a zip field are matched through the encoded key', () => {
  const bare = { Wedding: { a_zip: {}, nope: {} } }
  const result = checkConsistency({ categories: [categories[0]], base: bare, languages: [] })
  assert.deepEqual(result.orphans.map(item => item.entryKey), ['nope'])
  assert.deepEqual(result.missing, [{ category: 'Wedding', zip: 'b.zip' }])
})

test('translation coverage counts only entries that belong to the tree', () => {
  const translations = {
    es: { Wedding: { a_zip: { displayName: 'x' }, b_zip: { displayName: 'y' } }, 'Vol_2 Sale': { c_d_zip: { displayName: 'z' } } },
    vi: { Wedding: { a_zip: { displayName: 'x' } } },
  }
  const result = checkConsistency({ categories, base, translations, languages: ['es', 'vi', 'ja'] })
  assert.deepEqual(result.coverage, {
    es: { have: 3, total: 3 },
    vi: { have: 1, total: 3 },
    ja: { have: 0, total: 3 },
  })
})

test('empty or missing nodes are handled', () => {
  assert.deepEqual(checkConsistency({ categories: [], base: undefined, translations: undefined, languages: ['es'] }), {
    templates: 0,
    entries: 0,
    orphans: [],
    missing: [],
    coverage: { es: { have: 0, total: 0 } },
  })
})
