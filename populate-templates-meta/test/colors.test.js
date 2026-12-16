import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { classifyRgb, dominantColorsFromWebp, selectColors } from '../lib/colors.js'
import { COLORS } from '../lib/schema.js'

const REFERENCE = [
  [[0, 0, 0], 'black'],
  [[20, 20, 20], 'black'],
  [[40, 40, 45], 'black'],
  [[255, 255, 255], 'white'],
  [[245, 245, 245], 'white'],
  [[128, 128, 128], 'gray'],
  [[180, 180, 190], 'gray'],
  [[255, 0, 0], 'red'],
  [[200, 30, 40], 'red'],
  [[128, 0, 0], 'red'],
  [[250, 184, 199], 'pink'],
  [[255, 105, 180], 'pink'],
  [[255, 165, 0], 'orange'],
  [[250, 153, 51], 'orange'],
  [[255, 215, 0], 'yellow'],
  [[252, 217, 77], 'yellow'],
  [[255, 250, 205], 'yellow'],
  [[0, 128, 0], 'green'],
  [[74, 191, 107], 'green'],
  [[0, 0, 255], 'blue'],
  [[77, 140, 237], 'blue'],
  [[0, 0, 128], 'blue'],
  [[64, 224, 208], 'blue'],
  [[128, 0, 128], 'purple'],
  [[140, 102, 224], 'purple'],
  [[90, 0, 80], 'purple'],
  [[60, 0, 50], 'black'],
  [[139, 69, 19], 'brown'],
  [[101, 67, 33], 'brown'],
  [[160, 120, 90], 'brown'],
  [[210, 180, 140], 'brown'],
  [[233, 197, 169], 'brown'],
  [[247, 229, 196], 'white'],
  [[245, 235, 215], 'white'],
  [[209, 203, 189], 'white'],
  [[187, 178, 161], 'gray'],
]

for (const [rgb, expected] of REFERENCE) {
  test(`classifyRgb(${rgb.join(',')}) is ${expected}`, () => {
    assert.equal(classifyRgb(rgb), expected)
  })
}

test('every classification is one of the agreed buckets', () => {
  for (let r = 0; r < 256; r += 51) {
    for (let g = 0; g < 256; g += 51) {
      for (let b = 0; b < 256; b += 51) {
        assert.ok(COLORS.includes(classifyRgb([r, g, b])), `${r},${g},${b}`)
      }
    }
  }
})

test('selectColors discounts neutrals, orders by weighted share and drops tiny shares', () => {
  const coverage = [
    { name: 'white', share: 0.5 },
    { name: 'red', share: 0.3 },
    { name: 'blue', share: 0.07 },
    { name: 'green', share: 0.03 },
  ]
  assert.deepEqual(selectColors(coverage), ['red', 'white', 'blue'])
})

test('selectColors lets a dominant neutral outrank a minor chromatic colour', () => {
  const coverage = [
    { name: 'white', share: 0.47 },
    { name: 'blue', share: 0.25 },
    { name: 'brown', share: 0.1 },
    { name: 'orange', share: 0.07 },
  ]
  assert.deepEqual(selectColors(coverage), ['blue', 'white', 'brown'])
})

test('selectColors keeps a small neutral out and caps the list', () => {
  const coverage = [
    { name: 'pink', share: 0.4 },
    { name: 'purple', share: 0.2 },
    { name: 'blue', share: 0.2 },
    { name: 'yellow', share: 0.1 },
    { name: 'black', share: 0.1 },
  ]
  assert.deepEqual(selectColors(coverage), ['pink', 'purple', 'blue'])
  assert.deepEqual(selectColors(coverage, { maxColors: 2 }), ['pink', 'purple'])
  assert.deepEqual(selectColors([{ name: 'white', share: 0.97 }, { name: 'black', share: 0.03 }]), ['white'])
})

test('selectColors falls back to the largest share when nothing passes', () => {
  assert.deepEqual(selectColors([{ name: 'gray', share: 0.1 }, { name: 'red', share: 0.04 }]), ['gray'])
})

async function webp(width, height, background, blocks = []) {
  const composite = []
  for (const { color, left, top, w, h } of blocks) {
    composite.push({ input: { create: { width: w, height: h, channels: 3, background: color } }, left, top })
  }
  return sharp({ create: { width, height, channels: 3, background } }).composite(composite).webp({ lossless: true }).toBuffer()
}

test('a plain white image is just white', async () => {
  assert.deepEqual(await dominantColorsFromWebp(await webp(200, 300, { r: 255, g: 255, b: 255 })), ['white'])
})

test('a white poster with a large red block keeps both colours', async () => {
  const image = await webp(200, 200, { r: 255, g: 255, b: 255 }, [
    { color: { r: 220, g: 30, b: 40 }, left: 0, top: 0, w: 200, h: 80 },
  ])
  assert.deepEqual(await dominantColorsFromWebp(image), ['red', 'white'])
})

test('a dark poster with a small yellow accent keeps both', async () => {
  const image = await webp(200, 200, { r: 15, g: 15, b: 15 }, [
    { color: { r: 252, g: 217, b: 77 }, left: 0, top: 0, w: 200, h: 60 },
  ])
  assert.deepEqual(await dominantColorsFromWebp(image), ['black', 'yellow'])
})

test('thin dark text on white does not add black', async () => {
  const image = await webp(200, 200, { r: 255, g: 255, b: 255 }, [
    { color: { r: 10, g: 10, b: 10 }, left: 20, top: 90, w: 160, h: 12 },
  ])
  assert.deepEqual(await dominantColorsFromWebp(image), ['white'])
})
