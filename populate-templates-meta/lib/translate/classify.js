import splitWords from './data/split-words.json' with { type: 'json' }

export const KEEP_REASONS = {
  empty: 'Rỗng',
  symbols: 'Chỉ có số hoặc ký hiệu',
  contact: 'Chỉ có web, email, tài khoản hoặc số điện thoại',
  lorem: 'Lorem ipsum',
  'split-word': 'Từ bị xé thành nhiều layer',
  'single-letter': 'Chỉ có một chữ cái',
  ordinal: 'Đuôi số thứ tự đứng riêng',
  decoration: 'Chữ trang trí',
}

const TLD = '(?:com|net|org|info|biz|co|io|vn|shop|store|site|online|me|us|uk)'
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/giu
const URL = new RegExp(`(?:https?://|www\\.)\\S*[\\p{L}\\d]|(?<![\\p{L}\\d.@-])[a-z\\d-]+(?:\\.[a-z\\d-]+)*\\.${TLD}(?![\\p{L}\\d])(?:/\\S*)?`, 'giu')
const HANDLE = /(?<![\p{L}\d])@[\p{L}\d_][\p{L}\d_.]*[\p{L}\d_]/giu
const PHONE = /(?<![\p{L}\d.,$€£])\+?\(?\d(?:[ ().-]{0,3}\d){6,14}(?![\p{L}\d]|[.,]\d)/gu
const DATE = /^\d{1,4}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{2,4}(?!\d)|^(?:\d{1,2}\s{1,3}){1,2}(?:19|20)\d{2}$|^(?:19|20)\d{2}\s*-\s*(?:19|20)\d{2}$/

const LOREM_CORE = /^(?:lorem\p{L}*|loprem|ipsum|dolor(?:sit)?)$/iu
const LOREM_WORD = /^(?:lorem\p{L}*|loprem|ipsum|dolor\p{L}*|sit|amet|consect\p{L}*|adipi\p{L}*|elit\p{L}*|sed|diam|non\p{L}*|nibh|euismod\p{L}*|eiusmod\p{L}*|ei|usmod\p{L}*|tempor\p{L}*|incididunt|tincidunt|ut|et|laoreet\p{L}*|labore|magna|aliqu\p{L}*|erat|volutpat|enim|ad|minim|veniam|quis|nostr\p{L}*|exerci\p{L}*|ullamco\p{L}*|suscipit|lobortis|nisl|nisi|ex|ea|commodo|consequat|duis|aute\p{L}*|vel|iriure|nulla|dignis\p{L}*|fermentum|tenetur|sequi|perspiciatis|eveniet|libero)$/iu
const ORDINAL = /^(?:st|nd|rd|th)$/i

const MONTH = 'jan(?:uary)?|feb(?:ruary)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'
const WEEKDAY = 'mon(?:day)|tue(?:s|sday)|wed(?:s|nesday)|thu(?:rs|rsday)|fri(?:day)|sat(?:urday)|sun(?:day)'
const SHORT_NAME = 'mar(?:ch)?|may|mon|tues?|wed|thu|fri|sat|sun'
const BOUND = body => `(?<![\\p{L}])(?:${body})(?![\\p{L}])`
const DATETIME = [
  new RegExp(BOUND(`${MONTH}|${WEEKDAY}|o['’]clock|[ap]\\.m\\.?`), 'iu'),
  /(?<![\p{L}])\d{1,2}(?:\s?[:.]\s?\d{2})?\s*:?\s*[ap]\.?m\.?(?![\p{L}])/iu,
  /(?<![\p{L}\d])\d{1,2}\s?(?:st|nd|rd|th)(?![\p{L}])/iu,
  new RegExp(`^\\s*(?:${SHORT_NAME}|am|pm)[\\s.,]*$`, 'iu'),
  new RegExp(`\\d[\\s,.•/-]{0,3}(?:${SHORT_NAME})(?![\\p{L}])|${BOUND(SHORT_NAME)}[\\s,.•/-]{0,3}\\d`, 'iu'),
  /\d{1,2}h\d{0,2}(?![\p{L}])|\d\s*[年月日년월일시]|tháng\s*\d|ngày\s*\d/iu,
]

const compact = text => text.replace(/(?<=\S) (?=\S(?: |$))/gu, '')

function isSpacedOut(text) {
  return /^\S(?: +\S){4,}$/u.test(text)
}

function findPhones(text) {
  return [...text.matchAll(PHONE)].map(match => match[0]).filter(value => !DATE.test(value))
}

export function findProtected(text) {
  const parts = []
  let rest = text
  for (const pattern of [EMAIL, URL, HANDLE]) {
    parts.push(...rest.match(pattern) ?? [])
    rest = rest.replace(pattern, match => ' '.repeat(match.length))
  }
  parts.push(...findPhones(rest))
  return parts.sort((a, b) => text.indexOf(a) - text.indexOf(b))
}

function withoutParts(text, parts) {
  return parts.reduce((rest, part) => rest.replace(part, ' '), text)
}

function loremShare(text) {
  const words = text.match(/\p{L}+/gu) ?? []
  if (!words.some(word => LOREM_CORE.test(word))) return 0
  return words.filter(word => LOREM_WORD.test(word)).length / words.length
}

function findSplitWords(texts) {
  const found = new Set()
  const isPart = text => /^[a-z](?: ?[a-z])?$/i.test(text)
  let start = 0
  while (start < texts.length) {
    let end = start
    while (end < texts.length && isPart(texts[end])) end++
    const run = texts.slice(start, end)
    const distinct = new Set(run.map(text => text.toLowerCase()))
    const spaced = run.filter(text => /^[a-z] [a-z]$/i.test(text)).length
    const single = run.filter(text => text.length === 1).length
    if (distinct.size > 1 && (spaced >= 2 || single >= 3)) {
      for (let index = start; index < end; index++) found.add(index)
    }
    start = Math.max(end, start + 1)
  }
  for (const parts of splitWords) {
    for (let index = 0; index + parts.length <= texts.length; index++) {
      if (parts.every((part, offset) => texts[index + offset].toUpperCase() === part)) {
        parts.forEach((_, offset) => found.add(index + offset))
      }
    }
  }
  return found
}

function classifyText(text, isSplit) {
  const keep = (reason, flags = []) => ({ action: 'keep', reason, labels: [], protectedParts: [], flags })
  if (!text) return keep('empty')

  const plain = isSpacedOut(text) ? compact(text) : text
  const protectedParts = findProtected(plain)
  if (protectedParts.length && !/\p{L}/u.test(withoutParts(plain, protectedParts))) return keep('contact')
  if (!/\p{L}/u.test(text)) return keep('symbols')
  if (isSplit) return keep('split-word')
  if (/^\p{Script=Latin}$/u.test(text)) return keep('single-letter', ['single-letter'])
  if (ORDINAL.test(text)) return keep('ordinal', ['ordinal'])

  const share = loremShare(withoutParts(plain, protectedParts))
  if (share >= 0.5) return keep('lorem', share < 1 ? ['mixed-lorem'] : [])

  const labels = []
  if (DATETIME.some(pattern => pattern.test(plain))) labels.push('datetime')
  if (protectedParts.length) labels.push('contact')
  if (isSpacedOut(text)) labels.push('spaced')
  if (/^\S(?:\s*\n\s*\S)+$/u.test(text)) labels.push('vertical')
  return { action: 'translate', reason: '', labels, protectedParts, flags: share > 0 ? ['mixed-lorem'] : [] }
}

/** layers: text layers of one template in drawing order, [{ id, fontName, text }] */
export function classifyLayers(layers) {
  const texts = layers.map(layer => layer.text.trim())
  const split = findSplitWords(texts)
  return layers.map((layer, index) => ({
    ...layer,
    lines: texts[index] ? texts[index].split('\n').length : 0,
    ...classifyText(texts[index], split.has(index)),
  }))
}
