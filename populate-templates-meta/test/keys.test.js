import test from 'node:test'
import assert from 'node:assert/strict'
import { assertUniqueKeys, encodeKey } from '../lib/keys.js'

test('encodeKey replaces every character Firebase forbids', () => {
  assert.equal(encodeKey('Vol.2 Sale'), 'Vol_2 Sale')
  assert.equal(encodeKey('Love/Valentine'), 'Love_Valentine')
  assert.equal(encodeKey('a#b$c[d]e'), 'a_b_c_d_e')
  assert.equal(encodeKey('tab\there\u0001\u007f'), 'tab_here__')
  assert.equal(encodeKey('Design_Fri_7_08_2026_16_30_00.zip'), 'Design_Fri_7_08_2026_16_30_00_zip')
})

test('encodeKey keeps spaces, apostrophes and non-Latin text intact', () => {
  for (const title of ['Back to School', "Mother's Day", 'Đám Cưới', '結婚式', 'عيد', 'Lucky St Patrick’s Day']) {
    assert.equal(encodeKey(title), title)
  }
})

test('encodeKey rejects non-string input', () => {
  for (const value of [undefined, null, 7, {}]) {
    assert.throws(() => encodeKey(value), TypeError)
  }
})

test('assertUniqueKeys returns the key to name index', () => {
  const owners = assertUniqueKeys(['Wedding', 'Vol.2 Sale', 'Đám Cưới'], 'category')
  assert.equal(owners.get('Wedding'), 'Wedding')
  assert.equal(owners.get('Vol_2 Sale'), 'Vol.2 Sale')
  assert.equal(owners.get('Đám Cưới'), 'Đám Cưới')
})

test('assertUniqueKeys reports collisions with both names', () => {
  assert.throws(
    () => assertUniqueKeys(['A.B', 'A_B'], 'category'),
    /category key collision: "A\.B" and "A_B" both encode to "A_B"/,
  )
  assert.throws(() => assertUniqueKeys(['A/B', 'A.B'], 'zip'), /zip key collision/)
})

test('assertUniqueKeys reports duplicates and empty names', () => {
  assert.throws(() => assertUniqueKeys(['Sale', 'Sale'], 'category'), /Duplicate category: "Sale"/)
  assert.throws(() => assertUniqueKeys([''], 'category'), /Empty category name/)
})

test('assertUniqueKeys enforces the 768 byte key limit in bytes, not characters', () => {
  assert.doesNotThrow(() => assertUniqueKeys(['x'.repeat(768)], 'zip'))
  assert.throws(() => assertUniqueKeys(['x'.repeat(769)], 'zip'), /exceeds 768 bytes/)
  assert.throws(() => assertUniqueKeys(['Đ'.repeat(400)], 'zip'), /exceeds 768 bytes/)
})
