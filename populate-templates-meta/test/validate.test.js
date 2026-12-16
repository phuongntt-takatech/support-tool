import test from 'node:test'
import assert from 'node:assert/strict'
import { assertValidDraft, findDraftProblems } from '../lib/validate.js'

const TARGETS = ['debug', 'production']

function record(overrides = {}) {
  return {
    kind: 'generate',
    collectionKey: 'Birthday',
    collectionTitle: 'Birthday',
    zip: 't.zip',
    encodedZip: 't_zip',
    base: {
      zip: 't.zip',
      displayName: 'Party',
      category: 'Birthday',
      colors: ['white'],
      styles: ['playful'],
      orientation: 'portrait',
      tags: ['party'],
      searchContent: ['Happy Birthday'],
      schemaVersion: 1,
      generatedAt: '2026-10-22T10:00:00.000Z',
    },
    translations: {
      es: { displayName: 'Fiesta', category: 'Cumpleaños', tags: ['fiesta'], searchContent: [] },
    },
    ...overrides,
  }
}

function draft(...records) {
  return { formatVersion: 3, complete: true, sourceTarget: 'debug', records, failures: [] }
}

function problemsFor(overrides, baseOverrides) {
  const subject = record(overrides)
  if (baseOverrides) subject.base = { ...subject.base, ...baseOverrides }
  return findDraftProblems(draft(subject), { targets: TARGETS })
}

test('a complete, well formed draft has no problems', () => {
  assert.deepEqual(findDraftProblems(draft(record()), { targets: TARGETS }), [])
  assert.doesNotThrow(() => assertValidDraft(draft(record()), { targets: TARGETS }))
})

test('a patch record may omit the base metadata, a generate record may not', () => {
  const { base, ...withoutBase } = record()
  assert.deepEqual(findDraftProblems(draft({ ...withoutBase, kind: 'patch' }), { targets: TARGETS }), [])
  assert.match(findDraftProblems(draft(withoutBase), { targets: TARGETS })[0], /missing base metadata/)
})

test('unfinished, wrong format and unknown target drafts are rejected as a whole', () => {
  for (const bad of [
    null,
    { ...draft(record()), complete: false },
    { ...draft(record()), formatVersion: 2 },
    { ...draft(record()), sourceTarget: 'staging' },
    { ...draft(record()), records: 'nope' },
  ]) {
    const problems = findDraftProblems(bad, { targets: TARGETS })
    assert.equal(problems.length, 1)
    assert.match(problems[0], /Invalid or incomplete draft/)
  }
})

test('keys must follow the encoded collection title', () => {
  assert.match(problemsFor({ collectionKey: '0' })[0], /collectionKey does not match/)
  assert.match(problemsFor({ collectionKey: 'A.B', collectionTitle: 'A.B' })[0], /forbids/)
  assert.match(problemsFor({ encodedZip: 'a/b' })[0], /encodedZip/)
  assert.match(problemsFor({ collectionTitle: '' }).join('\n'), /collectionTitle is empty/)
})

test('base zip and category must agree with the record', () => {
  assert.match(problemsFor({}, { zip: 'other.zip' })[0], /zip differs/)
  assert.match(problemsFor({}, { category: 'Wedding' })[0], /category differs/)
  assert.match(problemsFor({}, { displayName: '  ' })[0], /displayName is empty/)
})

test('colours, styles and orientation must come from the agreed lists', () => {
  assert.match(problemsFor({}, { colors: [] })[0], /colors must list/)
  assert.match(problemsFor({}, { colors: ['white', 'red', 'blue', 'green'] })[0], /colors must list/)
  assert.match(problemsFor({}, { colors: ['beige'] })[0], /colors must list/)
  assert.match(problemsFor({}, { colors: ['red', 'red'] })[0], /colors must list/)
  assert.match(problemsFor({}, { styles: ['brutalist'] })[0], /styles must list/)
  assert.match(problemsFor({}, { styles: ['modern', 'bold', 'vintage'] })[0], /styles must list/)
  assert.deepEqual(problemsFor({}, { styles: [] }), [])
  assert.match(problemsFor({}, { orientation: null })[0], /orientation/)
  assert.match(problemsFor({}, { orientation: 'diagonal' })[0], /orientation/)
})

test('tags, searchContent and the schema version are checked', () => {
  assert.match(problemsFor({}, { tags: 'party' })[0], /tags must be a list/)
  assert.match(problemsFor({}, { tags: ['ok', ' '] })[0], /tags must be a list/)
  assert.match(problemsFor({}, { searchContent: [1] })[0], /searchContent must be a list/)
  assert.match(problemsFor({}, { schemaVersion: undefined })[0], /schemaVersion/)
  assert.match(problemsFor({}, { schemaVersion: 0 })[0], /schemaVersion/)
  assert.match(problemsFor({}, { translations: {} })[0], /must not embed translations/)
})

test('translations need a supported language and a complete block', () => {
  assert.match(problemsFor({ translations: { en: { displayName: 'x', category: '', tags: [], searchContent: [] } } })[0], /translation en .*not supported/)
  assert.match(problemsFor({ translations: { in: { displayName: 'x', category: '', tags: [], searchContent: [] } } })[0], /translation in .*not supported/)
  assert.match(problemsFor({ translations: { es: null } })[0], /translation es is not an object/)
  assert.match(problemsFor({ translations: { es: { displayName: '', category: 'c', tags: [], searchContent: [] } } })[0], /no displayName/)
  assert.match(problemsFor({ translations: { es: { displayName: 'x', tags: [], searchContent: [] } } })[0], /no category/)
  assert.match(problemsFor({ translations: { es: { displayName: 'x', category: '', tags: 'a', searchContent: [] } } })[0], /tags must be a list/)
  assert.deepEqual(problemsFor({ translations: {} }), [])
})

test('assertValidDraft lists the first problems and counts the rest', () => {
  const many = Array.from({ length: 13 }, (_, index) => record({ zip: `t${index}.zip`, collectionKey: 'wrong' }))
  assert.throws(
    () => assertValidDraft(draft(...many), { targets: TARGETS }),
    error => {
      assert.match(error.message, /Draft is not valid \(26 problems\)/)
      assert.match(error.message, /and 16 more/)
      assert.equal(error.message.split('\n').filter(line => line.startsWith('  - ')).length, 10)
      return true
    },
  )
  assert.throws(() => assertValidDraft(draft(record({ collectionKey: 'x' })), { targets: TARGETS }), /1 problem\)/)
})
