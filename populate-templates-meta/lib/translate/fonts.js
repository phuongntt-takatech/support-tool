import { readFile } from 'node:fs/promises'

export const DEFAULT_FONT = 'default'

const SUPPORT_FILE = new URL('./data/font-support.json', import.meta.url)
const NEEDS_FULL_SUPPORT = new Set(['am', 'ar', 'bn', 'fa', 'he', 'hi', 'ka', 'mr', 'ta', 'te', 'th'])
const IGNORED = /[\s\p{Cc}\p{Cf}\p{Variation_Selector}\p{Extended_Pictographic}]/u
const LETTER = /[\p{L}\p{M}]/u

function parseRanges(text) {
  return text.split(',').filter(Boolean).map(part => {
    const [start, end = start] = part.split('-').map(value => Number.parseInt(value, 16))
    return [start, end]
  })
}

function covers(ranges, codePoint) {
  let low = 0
  let high = ranges.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const [start, end] = ranges[middle]
    if (codePoint < start) high = middle - 1
    else if (codePoint > end) low = middle + 1
    else return true
  }
  return false
}

export function parseFontSupport(data) {
  if (data?.version !== 1 || !data.fonts) throw new Error('Unsupported font-support.json format.')
  return new Map(Object.entries(data.fonts).map(([name, font], order) => [name, {
    ...font,
    name,
    order,
    languages: new Set(font.languages),
    ranges: parseRanges(font.chars),
  }]))
}

export async function loadFontSupport(file = SUPPORT_FILE) {
  return parseFontSupport(JSON.parse(await readFile(file, 'utf8')))
}

export function missingChars(font, text, source = '') {
  const inSource = new Set(source.normalize('NFC'))
  const missing = new Set()
  for (const char of text.normalize('NFC')) {
    if (IGNORED.test(char) || covers(font.ranges, char.codePointAt(0))) continue
    if (!LETTER.test(char) && inSource.has(char)) continue
    missing.add(char)
  }
  return [...missing]
}

function packRank(font, language) {
  if (font.pack === 'common') return 0
  return font.pack === language ? 1 : 2
}

export function findCandidates(fonts, style, language) {
  return [...fonts.values()]
    .filter(font => font.style === style && font.languages.has(language))
    .sort((a, b) => packRank(a, language) - packRank(b, language) || b.layers - a.layers || a.order - b.order)
}

function canDraw(font, layers) {
  return layers.every(layer => !missingChars(font, layer.text, layer.source).length)
}

/** layers: translated layers of one template in one language, [{ id, fontName, source, text }] */
export function assignFonts({ fonts, language, layers }) {
  const groups = new Map()
  for (const layer of layers) {
    if (!layer.fontName) continue
    if (!groups.has(layer.fontName)) groups.set(layer.fontName, [])
    groups.get(layer.fontName).push(layer)
  }

  const assigned = {}
  const changes = []
  for (const [fontName, group] of groups) {
    const original = fonts.get(fontName)
    const usable = original && (!NEEDS_FULL_SUPPORT.has(language) || original.languages.has(language))
    if (usable && canDraw(original, group)) continue

    const replacement = original
      && findCandidates(fonts, original.style, language).find(font => canDraw(font, group))
    const to = replacement?.name ?? DEFAULT_FONT
    for (const layer of group) assigned[layer.id] = to
    changes.push({
      from: fontName,
      to,
      reason: original ? 'missing-chars' : 'unknown-font',
      missing: original ? [...new Set(group.flatMap(layer => missingChars(original, layer.text, layer.source)))] : [],
      pack: replacement?.pack ?? null,
      layers: group.map(layer => layer.id),
    })
  }
  return { fonts: assigned, changes }
}
