import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { archivePath, buildUpdates, chunkUpdates, estimateBytes, selectPublishable } from '../lib/publish.js'

const DESTINATION = {
  basePath: 'poster-maker/template-meta/base',
  translationsPath: 'poster-maker/template-meta/translations',
}

const category = (key, zips) => ({ key, title: key, zips })
const record = (collectionKey, zip, translations = {}, base = { zip }) => ({
  collectionKey,
  zip,
  encodedZip: zip.replace(/\./g, '_'),
  base,
  translations,
})

test('records whose category or zip is not in the target tree are skipped with a reason', () => {
  const categories = [category('Wedding', ['a.zip', 'b.zip']), category('Sale', ['c.zip'])]
  const records = [
    record('Wedding', 'a.zip'),
    record('Wedding', 'gone.zip'),
    record('Birthday', 'd.zip'),
    record('Sale', 'c.zip'),
  ]
  const { publishable, skipped } = selectPublishable(records, categories)

  assert.deepEqual(publishable.map(item => item.zip), ['a.zip', 'c.zip'])
  assert.deepEqual(skipped, [
    { collectionKey: 'Wedding', zip: 'gone.zip', reason: 'zip is not in the category of the target tree' },
    { collectionKey: 'Birthday', zip: 'd.zip', reason: 'category is not in the target tree' },
  ])
})

test('an empty target tree skips everything', () => {
  assert.equal(selectPublishable([record('A', 'a.zip')], []).publishable.length, 0)
})

test('buildUpdates writes base and translations to the nested paths', () => {
  const updates = buildUpdates(
    [record('Wedding', 'a.zip', { es: { displayName: 'Boda' }, vi: { displayName: 'Cưới' } })],
    DESTINATION,
  )
  assert.deepEqual(Object.keys(updates), [
    'poster-maker/template-meta/base/Wedding/a_zip',
    'poster-maker/template-meta/translations/es/Wedding/a_zip',
    'poster-maker/template-meta/translations/vi/Wedding/a_zip',
  ])
  assert.deepEqual(updates['poster-maker/template-meta/base/Wedding/a_zip'], { zip: 'a.zip' })
})

test('a patch record writes only translations and a missing encodedZip is derived', () => {
  const patch = { collectionKey: 'Wedding', zip: 'a.b.zip', translations: { es: { displayName: 'x' } } }
  assert.deepEqual(Object.keys(buildUpdates([patch], DESTINATION)), ['poster-maker/template-meta/translations/es/Wedding/a_b_zip'])
})

test('estimateBytes measures the serialized size in bytes', () => {
  assert.equal(estimateBytes({ a: 'Đ' }), Buffer.byteLength('{"a":"Đ"}'))
})

function sizedUpdates() {
  return {
    [`${DESTINATION.basePath}/X/1`]: { text: 'b'.repeat(100) },
    [`${DESTINATION.translationsPath}/es/X/1`]: { text: 't'.repeat(100) },
    [`${DESTINATION.basePath}/X/2`]: { text: 'b'.repeat(100) },
    [`${DESTINATION.translationsPath}/es/X/2`]: { text: 't'.repeat(100) },
  }
}

test('chunkUpdates writes translations before base records and respects the size limit', () => {
  const chunks = chunkUpdates(sizedUpdates(), 300, DESTINATION)
  assert.ok(chunks.length > 1)
  const order = chunks.flatMap(chunk => Object.keys(chunk))
  const lastTranslation = Math.max(...order.map((path, index) => (path.includes('/translations/') ? index : -1)))
  const firstBase = order.findIndex(path => path.includes('/base/'))
  assert.ok(lastTranslation < firstBase)
  assert.equal(order.length, 4)
  for (const chunk of chunks) assert.ok(estimateBytes(chunk) <= 400)
})

test('chunkUpdates keeps a single oversized entry alone and returns one chunk when everything fits', () => {
  const big = { [`${DESTINATION.basePath}/X/1`]: { text: 'x'.repeat(1000) }, [`${DESTINATION.basePath}/X/2`]: { text: 'y' } }
  assert.deepEqual(chunkUpdates(big, 100, DESTINATION).map(chunk => Object.keys(chunk).length), [1, 1])
  assert.equal(chunkUpdates(sizedUpdates(), 1_000_000, DESTINATION).length, 1)
  assert.deepEqual(chunkUpdates({}, 100, DESTINATION), [])
})

test('archivePath files the draft under archive/ with a label and a filesystem safe timestamp', () => {
  const path = archivePath(join('/work', 'output', 'debug', 'draft.json'), 'published', new Date('2026-10-23T08:30:05.123Z'))
  assert.equal(path, join('/work', 'output', 'debug', 'archive', 'draft.published-2026-10-23T08-30-05Z.json'))
})
