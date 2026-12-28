import { hashText, layersFor } from './context.js'
import { LANGUAGE_CODES } from './languages.js'

export const SAMPLE_SIZE = 20
const COMPARE_SIZE = 5
const IMAGE_SIZE = 2
const PER_CATEGORY = 2

const NAMES = /(?<!\p{L})(?:dj|mc|mr|mrs|ms|dr|street|str|avenue|road|hotel|club|restaurant)(?!\p{L})|^\s*\p{Lu}[\p{L}.]+\s*(?:&|and|\+)\s*\p{Lu}[\p{L}.]+\s*$/iu
const NOT_ENGLISH = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Devanagari}\p{Script=Thai}]|[ăđơưĂĐƠƯạ-ỹẠ-Ỹ]/u

const KINDS = [
  { label: 'nhiều layer', least: 12, score: layers => layers.length },
  { label: 'đoạn văn dài', least: 25, score: layers => Math.max(0, ...layers.map(layer => layer.text.split(/\s+/).length)) },
  { label: 'nhiều ngày giờ', least: 3, score: layers => layers.filter(layer => layer.labels.includes('datetime')).length },
  { label: 'tên người, địa chỉ', least: 2, score: layers => layers.filter(layer => NAMES.test(layer.text)).length },
  { label: 'chữ xếp dọc', least: 1, score: layers => layers.filter(layer => layer.stacked).length },
  { label: 'chủ đề nhạy cảm', least: 1, score: (layers, context) => context.sensitive.length },
  { label: 'gốc không phải tiếng Anh', least: 1, score: layers => layers.filter(layer => NOT_ENGLISH.test(layer.text)).length },
  { label: 'AM/PM tách layer', least: 1, score: layers => layers.filter(layer => layer.meridiem).length },
]

export function describeTemplate({ categoryKey, category, zip, context }) {
  const layers = context.layers.filter(layer => layer.translate)
  const scores = KINDS.map(({ score, least }) => { const value = score(layers, context); return value >= least ? value : 0 })
  return {
    categoryKey, category, zip, layers: layers.length, scores,
    texts: LANGUAGE_CODES.reduce((sum, language) => sum + layersFor(context, language).length, 0),
    signature: hashText(layers.map(layer => layer.text.toLowerCase().replace(/\s+/g, ' ')).sort().join('\n')),
  }
}

const idOf = item => `${item.categoryKey}/${item.zip}`

/** Takes the hardest template of each kind in turn, so every kind of difficulty is covered. */
export function chooseSample(templates, { size = SAMPLE_SIZE, skip = [] } = {}) {
  const usable = templates.filter(item => item.layers && !skip.includes(item.zip)).sort((a, b) => idOf(a).localeCompare(idOf(b), 'en'))
  const chosen = []
  const signatures = new Set()
  const perCategory = {}
  const take = kind => {
    const free = usable.filter(item => !signatures.has(item.signature) && (perCategory[item.categoryKey] ?? 0) < PER_CATEGORY)
    const score = item => (kind === null ? item.scores.filter(Boolean).length * 100 + item.layers : item.scores[kind])
    const best = free.reduce((top, item) => (score(item) > (top ? score(top) : 0) ? item : top), null)
    if (!best) return false
    signatures.add(best.signature)
    perCategory[best.categoryKey] = (perCategory[best.categoryKey] ?? 0) + 1
    chosen.push({
      categoryKey: best.categoryKey, category: best.category, zip: best.zip, layers: best.layers,
      reasons: KINDS.filter((_, index) => best.scores[index]).map(item => item.label),
    })
    return true
  }
  let found = true
  while (found && chosen.length < size) {
    found = false
    for (let kind = 0; kind < KINDS.length && chosen.length < size; kind++) found = take(kind) || found
  }
  while (chosen.length < size && take(null));
  return chosen
}

export function buildSample(templates, { skip = [], now = new Date().toISOString() } = {}) {
  const withText = templates.filter(item => item.layers)
  return {
    version: 1,
    createdAt: now,
    skip,
    population: { templates: templates.length, withText: withText.length, texts: withText.reduce((sum, item) => sum + item.texts, 0) },
    templates: chooseSample(templates, { skip }),
  }
}

export const SAMPLE_GROUPS = {
  compare: list => list.slice(0, COMPARE_SIZE),
  image: list => list.slice(0, IMAGE_SIZE),
  rest: list => list.slice(COMPARE_SIZE),
  all: list => list,
}

export function sampleGroup(sample, name) {
  if (!Object.hasOwn(SAMPLE_GROUPS, name)) throw new Error(`--sample must be one of: ${Object.keys(SAMPLE_GROUPS).join(', ')}.`)
  return SAMPLE_GROUPS[name](sample.templates)
}
