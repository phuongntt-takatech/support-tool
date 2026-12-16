const NUMERIC_ONLY = /^[\d\s%+\-.,/x]+$/u
const SPECIAL_ONLY = /^[\p{P}\p{S}\s]+$/u

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'
const WEEKDAYS = 'mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?'
const PLACEHOLDER_PATTERNS = [
  /lorem|ipsum/i,
  /\b(your|here|company|contact)\b/i,
  /https?:\/\/|www\.|\.(com|net|org|co|io)\b/i,
  /\S+@\S+\.\S+/,
  /\+?\d[\d\s().-]{6,}\d/,
  new RegExp(`\\b(${MONTHS})\\.?\\s+\\d{1,2}\\b|\\b\\d{1,2}(st|nd|rd|th)?\\s+(${MONTHS})\\b`, 'i'),
  /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/,
  /\b\d{1,2}[:.]\d{2}\s*(am|pm)?\b/i,
  /^\d{1,5}\s+\S+.*\b(street|st\.?|avenue|ave\.?|road|rd\.?|blvd|lane|drive|dc|ny|city)\b/i,
  new RegExp(`^(?:${MONTHS}|${WEEKDAYS})\\.?$`, 'i'),
]

const ACRONYMS = new Set([
  'DJ', 'MC', 'PM', 'AM', 'FM', 'TV', 'HD', 'ID', 'OK', 'UK', 'USA', 'UAE', 'NYC', 'LA',
  'VIP', 'DIY', 'BBQ', 'EDM', 'CEO', 'FAQ', 'RSVP', 'SPA',
])

export function searchCandidatesFromTemplateJson(json, { maxItems = 20 } = {}) {
  const layers = Array.isArray(json?.layers) ? json.layers : []
  const seen = new Set()
  const found = []
  let dropped = 0

  for (const [order, layer] of layers.entries()) {
    if (layer?.type !== 'Text') continue
    const text = cleanLine(typeof layer.text === 'string' ? layer.text : '')
    if (text.length < 2 || NUMERIC_ONLY.test(text) || SPECIAL_ONLY.test(text)) continue

    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)

    if (isPlaceholderText(text) || isTooLong(text)) {
      dropped++
      continue
    }
    found.push({ text, size: effectiveTextSize(layer), order })
  }

  found.sort((a, b) => b.size - a.size || a.order - b.order)
  return { candidates: found.slice(0, maxItems).map(({ text, size }) => ({ text, size })), dropped }
}

export function isPlaceholderText(text) {
  return PLACEHOLDER_PATTERNS.some(pattern => pattern.test(text))
}

export function smartCase(text) {
  return text.replace(/\S+/gu, word => {
    const latin = word.replace(/[^A-Za-z]/g, '')
    if (latin.length < 2 || word !== word.toUpperCase() || ACRONYMS.has(latin)) return word
    return word.toLowerCase().replace(/[a-z]/, letter => letter.toUpperCase())
  })
}

export function resolveSearchContent(selection, candidates, { limit = 8 } = {}) {
  const result = { values: [], fallbackCount: 0, invalidCount: 0 }
  const seen = new Set()

  for (const item of Array.isArray(selection) ? selection : []) {
    if (result.values.length >= limit) break
    const picked = pickCandidate(item, candidates)
    if (!picked) {
      result.invalidCount++
      continue
    }

    const { source, display } = picked
    let value
    if (display && sameWords(display, source)) {
      value = collapseSpaces(display)
    } else {
      value = smartCase(source)
      result.fallbackCount++
    }

    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.values.push(value)
  }
  return result
}

function pickCandidate(item, candidates) {
  if (typeof item === 'number') return byId(item, candidates, null)
  if (typeof item === 'string') {
    const match = candidates.find(candidate => sameWords(candidate.text, item))
    return match ? { source: match.text, display: item } : null
  }
  if (!item || typeof item !== 'object') return null

  const display = typeof item.display === 'string' ? item.display : null
  return byId(item.id, candidates, display) ?? (display ? pickCandidate(display, candidates) : null)
}

function byId(id, candidates, display) {
  const number = Number(id)
  if (!Number.isInteger(number) || number < 1 || number > candidates.length) return null
  return { source: candidates[number - 1].text, display }
}

function effectiveTextSize(layer) {
  const base = Number(layer.textSize) || 1
  const matrix = Array.isArray(layer.matrix) ? layer.matrix : []
  const scale = Math.hypot(Number(matrix[0]) || 0, Number(matrix[3]) || 0) || 1
  return Math.round(base * scale * 10) / 10
}

const LEADING_NOISE = /^[\s\-–—•·*+>"'“”‘’«»([]+/u
const TRAILING_NOISE = /[\s,;:\-–—"'“”‘’«»)\]]+$/u
const MAX_WORDS = 5
const MAX_LENGTH = 40

function cleanLine(text) {
  return collapseSpaces(text).replace(LEADING_NOISE, '').replace(TRAILING_NOISE, '')
}

function isTooLong(text) {
  return text.length > MAX_LENGTH || text.split(' ').length > MAX_WORDS
}

function collapseSpaces(text) {
  return text.replace(/\s+/g, ' ').trim()
}

function sameWords(a, b) {
  return normalizeForCompare(a) === normalizeForCompare(b)
}

function normalizeForCompare(text) {
  return collapseSpaces(text.normalize('NFKC')).toLowerCase()
}
