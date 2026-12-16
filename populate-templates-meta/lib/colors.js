import sharp from 'sharp'
import { COLORS, MAX_COLORS } from './schema.js'

const BLACK_LIGHTNESS = 0.12
const WHITE_LIGHTNESS = 0.93
const ACHROMATIC_CHROMA = 0.12
const GRAY_DARK_MAX = 0.25
const GRAY_LIGHT_MIN = 0.75
const BROWN_MAX_LIGHTNESS = 0.4
const BROWN_MAX_CHROMA = 0.3
const CREAM_MIN_LIGHTNESS = 0.8
const PINK_FROM_RED_MIN_LIGHTNESS = 0.72
const DARK_MAGENTA_MAX_LIGHTNESS = 0.28

const MIN_CHROMATIC_SHARE = 0.05
const MIN_ACHROMATIC_SHARE = 0.15
const ACHROMATIC_WEIGHT = 0.5
const ACHROMATIC = new Set(['black', 'white', 'gray'])

const SAMPLE_SIZE = 64
const CLUSTERS = 6
const MAX_ITERATIONS = 8

export function classifyRgb([r, g, b]) {
  const { h, l, c } = toHueLightnessChroma(r, g, b)

  if (l < BLACK_LIGHTNESS) return 'black'
  if (c < ACHROMATIC_CHROMA) {
    if (l < GRAY_DARK_MAX) return 'black'
    if (l > GRAY_LIGHT_MIN) return 'white'
    return 'gray'
  }
  if (l > WHITE_LIGHTNESS) return 'white'

  const warm = h >= 15 && h < 50
  if (warm && l < BROWN_MAX_LIGHTNESS) return 'brown'
  if (warm && c < BROWN_MAX_CHROMA) return l >= CREAM_MIN_LIGHTNESS ? 'white' : 'brown'

  if (h >= 345 || h < 15) return l > PINK_FROM_RED_MIN_LIGHTNESS ? 'pink' : 'red'
  if (h < 42) return 'orange'
  if (h < 68) return 'yellow'
  if (h < 165) return 'green'
  if (h < 255) return 'blue'
  if (h < 300) return 'purple'
  return l < DARK_MAGENTA_MAX_LIGHTNESS ? 'purple' : 'pink'
}

export function selectColors(coverage, { maxColors = MAX_COLORS } = {}) {
  const picked = coverage
    .map(entry => ({ ...entry, neutral: ACHROMATIC.has(entry.name) }))
    .filter(entry => entry.share >= (entry.neutral ? MIN_ACHROMATIC_SHARE : MIN_CHROMATIC_SHARE))
    .map(entry => ({ name: entry.name, score: entry.share * (entry.neutral ? ACHROMATIC_WEIGHT : 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, maxColors)
    .map(entry => entry.name)
  return picked.length ? picked : coverage.slice(0, 1).map(entry => entry.name)
}

export async function colorCoverageFromWebp(webpBuffer) {
  const shares = new Map()
  for (const { name, share } of await colorClustersFromWebp(webpBuffer)) {
    shares.set(name, (shares.get(name) ?? 0) + share)
  }
  return COLORS
    .filter(name => shares.has(name))
    .map(name => ({ name, share: shares.get(name) }))
    .sort((a, b) => b.share - a.share)
}

export async function colorClustersFromWebp(webpBuffer) {
  const { data, info } = await sharp(webpBuffer)
    .resize(SAMPLE_SIZE, SAMPLE_SIZE, { fit: 'fill' })
    .flatten({ background: '#ffffff' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const pixels = []
  for (let i = 0; i < data.length; i += info.channels) {
    pixels.push([data[i], data[i + 1], data[i + 2]])
  }

  return kmeans(pixels, CLUSTERS, MAX_ITERATIONS)
    .map(({ center, size }) => ({
      rgb: center.map(Math.round),
      share: size / pixels.length,
      name: classifyRgb(center),
    }))
    .sort((a, b) => b.share - a.share)
}

export async function dominantColorsFromWebp(webpBuffer, options) {
  return selectColors(await colorCoverageFromWebp(webpBuffer), options)
}

function toHueLightnessChroma(r, g, b) {
  const red = r / 255
  const green = g / 255
  const blue = b / 255
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const chroma = max - min

  let hue = 0
  if (chroma !== 0) {
    if (max === red) hue = ((green - blue) / chroma) % 6
    else if (max === green) hue = (blue - red) / chroma + 2
    else hue = (red - green) / chroma + 4
    hue *= 60
    if (hue < 0) hue += 360
  }
  return { h: hue, l: (max + min) / 2, c: chroma }
}

function kmeans(points, k, maxIter) {
  if (points.length === 0) return []
  const centers = seedKmeansPP(points, k)
  const assignments = new Array(points.length).fill(0)

  for (let iter = 0; iter < maxIter; iter++) {
    let moved = false
    for (let i = 0; i < points.length; i++) {
      let best = 0
      let bestDist = Infinity
      for (let c = 0; c < centers.length; c++) {
        const d = sqDist(points[i], centers[c])
        if (d < bestDist) { bestDist = d; best = c }
      }
      if (assignments[i] !== best) { assignments[i] = best; moved = true }
    }
    if (!moved) break

    const sums = centers.map(() => [0, 0, 0, 0])
    for (let i = 0; i < points.length; i++) {
      const c = assignments[i]
      sums[c][0] += points[i][0]
      sums[c][1] += points[i][1]
      sums[c][2] += points[i][2]
      sums[c][3] += 1
    }
    for (let c = 0; c < centers.length; c++) {
      if (sums[c][3] === 0) continue
      centers[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]]
    }
  }

  const counts = new Array(centers.length).fill(0)
  for (const a of assignments) counts[a]++
  return centers.map((center, i) => ({ center, size: counts[i] })).filter(cluster => cluster.size > 0)
}

function seedKmeansPP(points, k) {
  const centers = [points[Math.floor(points.length / 2)]]
  while (centers.length < k) {
    let best = points[0]
    let bestDist = -1
    for (const p of points) {
      let minToCenter = Infinity
      for (const c of centers) {
        const d = sqDist(p, c)
        if (d < minToCenter) minToCenter = d
      }
      if (minToCenter > bestDist) { bestDist = minToCenter; best = p }
    }
    centers.push(best)
  }
  return centers.map(p => [...p])
}

function sqDist(a, b) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
}
