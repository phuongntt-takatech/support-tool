import { allowsMonthNumber, GLOSSARY, keptPhrase, timesFor } from './context.js'
import { findMonths, findTimes } from './datetime.js'
import { canStack, graphemes, scriptsOf, usesLatin } from './languages.js'

export const ISSUES = {
  missing: 'Thiếu bản dịch',
  empty: 'Bản dịch rỗng',
  lines: 'Sai số dòng',
  digits: 'Dùng chữ số không phải 0–9',
  numbers: 'Sai hoặc thiếu số',
  protected: 'Mất số điện thoại, web hoặc email',
  script: 'Sai hệ chữ',
  latin: 'Còn chữ Latin',
  english: 'Còn từ tiếng Anh',
  identical: 'Giống hệt bản gốc',
  long: 'Dài hơn bản gốc nhiều',
  horizontal: 'Chữ xếp dọc phải viết ngang',
  echo: 'Chữ và bóng của nó khác nhau, sẽ đè lên nhau',
  sensitive: 'Chủ đề nhạy cảm, cần đọc kỹ',
}

/** What a person can do about an error that blocks publishing. */
export const FIXES = {
  missing: 'Gõ bản dịch vào ô trống, hoặc chạy lại mục 3 trong menu',
  empty: 'Gõ bản dịch vào ô trống, hoặc chạy lại mục 3 trong menu',
  lines: 'Xuống dòng cho đủ số dòng của bản gốc',
  digits: 'Đổi các chữ số sang 0–9',
  numbers: 'Ghi lại đủ các số của bản gốc, không thêm số mới',
  protected: 'Chép lại y nguyên số điện thoại, web hoặc email của bản gốc',
  script: 'Viết lại bằng đúng hệ chữ của ngôn ngữ này',
  echo: 'Chạy mục 8 trong menu để dịch lại cả cụm',
}

const ENGLISH = /(?<!\p{L})(?:street|str|avenue|ave|road|lane|the|with|your|our|and|free)(?!\p{L})/giu

const NATIVE_ABBREVIATION = { de: ['str'], ro: ['str'] }

/** Worth asking the model again: every error, and text that was left untranslated. */
export const needsRetry = issue => issue.level === 'error' || issue.code === 'latin' || issue.code === 'english'

const MAX_GROWTH = 1 / 0.65
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const LOREM = /(?<!\p{L})(?:lorem|loprem|ipsum|dolor|sit|amet)(?!\p{L})/giu
const NUMERIC_MONTH = /(?<!\d)(?:1[0-2]|0?[1-9])\s*[월月]|tháng\s*(?:1[0-2]|0?[1-9])(?!\d)/giu

const without = (text, parts) => parts.reduce((rest, part) => rest.replace(part, ' '), text)
const numbersIn = text => (text.match(/\d+/g) ?? []).map(value => String(Number(value)))

function take(pool, value) {
  const index = pool.indexOf(value)
  if (index === -1) return false
  pool.splice(index, 1)
  return true
}

/** Letter-spaced numbers read as one: "1 2 3" is 123. */
const joinDigits = text => text.replace(/(?<![\d.,:] ?)\d(?: \d){2,}(?! ?[\d.,:])/g, run => run.replace(/ /g, ''))

/** "H0USE": a zero typed instead of the letter O is not a number, and must not reach the translation. */
const mendZeros = text => text.replace(/(?<=\p{L})0(?=\p{L}{2})/gu, 'O')

function checkNumbers(layer, language, text) {
  const source = mendZeros(layer.text)
  const problem = compareNumbers(layer, language, source, text)
  if (!problem || joinDigits(source) === source) return problem
  return compareNumbers(layer, language, joinDigits(source), joinDigits(text)) && problem
}

function compareNumbers(layer, language, source, text) {
  const { rest } = findTimes(without(source, layer.protectedParts))
  const required = numbersIn(rest.replace(NUMERIC_MONTH, ' '))
  const optional = allowsMonthNumber(language) || NUMERIC_MONTH.test(layer.text) ? findMonths(layer.text).map(String) : []
  NUMERIC_MONTH.lastIndex = 0
  for (const time of timesFor(layer, language)) {
    required.push(String(time.hour))
    if (time.minute === '00') optional.push('0')
    else required.push(String(Number(time.minute)))
  }
  const found = numbersIn(without(text, layer.protectedParts))
  const missing = required.filter(value => !take(found, value))
  const extra = found.filter(value => !take(optional, value))
  if (!missing.length && !extra.length) return null
  return [missing.length && `thiếu ${missing.join(', ')}`, extra.length && `thừa ${extra.join(', ')}`].filter(Boolean).join('; ')
}

const latinIn = (terms, language) => terms.flatMap(term => term.translations[language].toLowerCase().match(/\p{Script=Latin}+/gu) ?? [])

const latinTerms = new Map()
/** The words of a kept phrase count only on a poster with that phrase: "Happy" alone still has to be translated. */
function allowedLatin(layer, language) {
  if (!latinTerms.has(language)) latinTerms.set(language, latinIn(GLOSSARY.filter(term => !keptPhrase(term, language)), language))
  return new Set([...latinTerms.get(language), ...latinIn((layer.terms ?? []).filter(term => keptPhrase(term, language)), language)])
}

/** Words that are normally written in Latin letters in a language with another script. */
const KEPT_IN_LATIN = { el: /(?<!\p{L})(?:e\s?-?\s?sports?|gaming)(?!\p{L})/giu }

function checkScript(layer, language, text) {
  const plain = without(text, layer.protectedParts).replace(LOREM, ' ').replace(KEPT_IN_LATIN[language] ?? /$^/, ' ')
  const own = new RegExp(`[${scriptsOf(language).map(script => `\\p{Script=${script}}`).join('')}]`, 'u')
  const letters = plain.match(/\p{L}/gu) ?? []
  const foreign = letters.filter(char => !own.test(char) && !/[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(char))
  if (foreign.length) return { level: 'error', code: 'script', detail: [...new Set(foreign)].slice(0, 10).join(' ') }
  if (usesLatin(language)) {
    const source = new Set((layer.text.match(ENGLISH) ?? []).map(word => word.toLowerCase()))
    const kept = (plain.match(ENGLISH) ?? []).filter(word => source.has(word.toLowerCase()) && !NATIVE_ABBREVIATION[language]?.includes(word.toLowerCase()))
    return kept.length ? { level: 'warning', code: 'english', detail: kept.join(' ') } : null
  }
  const allowed = allowedLatin(layer, language)
  const words = (plain.match(/(?<![\p{L}\d])\p{Script=Latin}+/gu) ?? []).filter(word => !allowed.has(word.toLowerCase()))
  if (!words.length) return null
  if (!letters.some(char => own.test(char))) return { level: 'error', code: 'script', detail: words.join(' ') }
  return { level: 'warning', code: 'latin', detail: words.join(' ') }
}

const NO_SPACES = ['ja', 'zh-Hans', 'th']

/** The pieces that can stand on a line of their own. A time such as 14:00 is one piece. */
function piecesOf(text, language) {
  const words = text.split(/\s+/).filter(Boolean)
  if (!NO_SPACES.includes(language)) return words.length
  const segmenter = new Intl.Segmenter(language, { granularity: 'word' })
  return words.reduce((sum, word) => sum + (/^[\d:.,%]+$/.test(word) ? 1 : [...segmenter.segment(word)].filter(part => part.isWordLike).length), 0)
}

/** A translation with fewer words than the original has lines cannot fill them, so each word on its own line is enough. */
const tooShortToFill = (text, lines, wanted, language) => lines < wanted && lines === piecesOf(text, language)

const widest = (text, language) => Math.max(...text.split('\n').map(line => graphemes(line.trim(), language)
  .reduce((sum, char) => sum + (WIDE.test(char) ? 1.7 : 1), 0)))

export function normalizeText(raw) {
  const text = String(raw).normalize('NFC').replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).join('\n').trim()
  return text.replace(/[\u1c90-\u1cbf]/g, char => char.toLowerCase())
}

export function stackText(text, language) {
  const word = text.replace(/\s+/g, ' ')
  return canStack(language) ? graphemes(word, language).map(char => char.trim()).join('\n') : word
}

export const unstack = text => text.split('\n').map(char => char || ' ').join('')

export function describeIssue({ code, detail }) {
  return `${ISSUES[code]}${detail ? ` (${detail})` : ''}`
}

/** Returns the text to store and what is wrong with it. An error blocks publishing, a warning asks for a look. */
export function verifyLayer(layer, language, raw) {
  const issues = []
  const add = (level, code, detail = '') => issues.push({ layer: layer.id, level, code, detail })
  if (typeof raw !== 'string') {
    add('error', 'missing')
    return { text: null, issues }
  }
  const plain = normalizeText(raw)
  if (!plain) {
    add('error', 'empty')
    return { text: null, issues }
  }
  const text = layer.stacked ? stackText(plain, language) : plain
  const lines = text.split('\n').length

  if (layer.stacked) {
    if (!canStack(language)) add('warning', 'horizontal')
    else if (lines > graphemes(layer.text, 'en').length * MAX_GROWTH) add('warning', 'long', `${lines} dòng`)
  } else {
    const fits = lines === layer.lines || tooShortToFill(plain, lines, layer.lines, language)
    if (!fits) add('error', 'lines', `cần ${layer.lines}, có ${lines}`)
    const before = widest(layer.text, 'en')
    const after = widest(plain, language)
    if (fits && after > before * MAX_GROWTH && after - before >= 4) add('warning', 'long', `gấp ${(after / before).toFixed(1)} lần`)
  }

  const lost = layer.protectedParts.filter(part => !plain.includes(part))
  if (lost.length) add('error', 'protected', lost.join(' | '))
  if (/[^\P{Nd}0-9]/u.test(plain)) add('error', 'digits')
  else {
    const numbers = checkNumbers(layer, language, plain)
    if (numbers) add('error', 'numbers', numbers)
  }
  const script = checkScript(layer, language, plain)
  if (script) add(script.level, script.code, script.detail)

  const words = without(plain, layer.protectedParts).toLowerCase().match(/\p{L}+/gu) ?? []
  if (plain.toLowerCase() === layer.text.toLowerCase() && usesLatin(language) && !words.every(word => allowedLatin(layer, language).has(word))) {
    add('warning', 'identical')
  }
  return { text, issues }
}
