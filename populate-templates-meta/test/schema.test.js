import test from 'node:test'
import assert from 'node:assert/strict'
import { COLORS, STYLES, ORIENTATIONS, SCHEMA_VERSION, MAX_COLORS, MAX_STYLES } from '../lib/schema.js'

test('colors are the 11 agreed buckets without duplicates', () => {
  assert.equal(COLORS.length, 11)
  assert.equal(new Set(COLORS).size, COLORS.length)
  assert.ok(COLORS.includes('gray'))
  assert.ok(COLORS.includes('brown'))
})

test('styles are the 7 agreed values without the retired ones', () => {
  assert.deepEqual(STYLES, ['modern', 'minimalist', 'elegant', 'vintage', 'playful', 'bold', 'artistic'])
  for (const retired of ['brutalist', 'industrial', 'cute', 'classic']) {
    assert.ok(!STYLES.includes(retired), retired)
  }
})

test('orientations and limits', () => {
  assert.deepEqual(ORIENTATIONS, ['portrait', 'landscape', 'square'])
  assert.equal(SCHEMA_VERSION, 1)
  assert.equal(MAX_COLORS, 3)
  assert.equal(MAX_STYLES, 2)
})
