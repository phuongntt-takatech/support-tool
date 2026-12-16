import test from 'node:test'
import assert from 'node:assert/strict'
import { listCategories } from '../lib/tree.js'

const TREE = [
  { title: 'Wedding', templates: ['a.zip', 'b.zip'], freeTemplates: ['a.zip'] },
  { title: 'Vol.2 Sale', templates: ['c.zip'] },
  { title: 'Birthday', templates: ['d.zip'] },
]

test('categories are keyed by the encoded title, not by their position', () => {
  assert.deepEqual(listCategories(TREE).map(({ key, title, zips }) => ({ key, title, zips })), [
    { key: 'Wedding', title: 'Wedding', zips: ['a.zip', 'b.zip'] },
    { key: 'Vol_2 Sale', title: 'Vol.2 Sale', zips: ['c.zip'] },
    { key: 'Birthday', title: 'Birthday', zips: ['d.zip'] },
  ])
  const reordered = listCategories([TREE[2], TREE[0]])
  assert.deepEqual(reordered.map(category => category.key), ['Birthday', 'Wedding'])
})

test('array holes and keyed objects both work', () => {
  const holey = [null, TREE[0], undefined, TREE[2]]
  assert.deepEqual(listCategories(holey).map(category => category.key), ['Wedding', 'Birthday'])
  assert.deepEqual(listCategories({ 1: TREE[0], 3: TREE[2] }).map(category => category.key), ['Wedding', 'Birthday'])
  assert.deepEqual(listCategories(null), [])
  assert.deepEqual(listCategories({}), [])
})

test('a category without a title stops the run', () => {
  assert.throws(() => listCategories([{ templates: ['a.zip'] }]), /no title/)
  assert.throws(() => listCategories([{ title: '  ', templates: [] }]), /no title/)
})

test('titles that encode to the same key are rejected even when filtered out', () => {
  const colliding = [{ title: 'A.B', templates: [] }, { title: 'A_B', templates: [] }]
  assert.throws(() => listCategories(colliding), /category key collision/)
  assert.throws(() => listCategories(colliding, { only: 'A.B' }), /category key collision/)
  assert.throws(() => listCategories([{ title: 'Sale' }, { title: 'Sale' }]), /Duplicate category/)
})

test('only and skip match either the title or the encoded key', () => {
  assert.deepEqual(listCategories(TREE, { only: 'Vol.2 Sale' }).map(category => category.key), ['Vol_2 Sale'])
  assert.deepEqual(listCategories(TREE, { only: 'Vol_2 Sale' }).map(category => category.key), ['Vol_2 Sale'])
  assert.deepEqual(listCategories(TREE, { only: 'Missing' }), [])
  assert.deepEqual(
    listCategories(TREE, { skip: new Set(['Wedding', 'Vol_2 Sale']) }).map(category => category.key),
    ['Birthday'],
  )
})

test('duplicate and invalid zip names are reported or ignored, collisions stop the run', () => {
  const tree = [{ title: 'Wedding', templates: ['a.zip', null, '', 7, 'a.zip', 'b.zip'] }]
  const [category] = listCategories(tree)
  assert.deepEqual(category.zips, ['a.zip', 'b.zip'])
  assert.deepEqual(category.duplicates, ['a.zip'])

  assert.throws(
    () => listCategories([{ title: 'Wedding', templates: ['a.b.zip', 'a_b_zip'] }]),
    /zip in "Wedding" key collision/,
  )
})

test('a category without a template list has no zips', () => {
  assert.deepEqual(listCategories([{ title: 'Empty' }, { title: 'Odd', templates: 'x' }]).map(category => category.zips), [[], []])
})
