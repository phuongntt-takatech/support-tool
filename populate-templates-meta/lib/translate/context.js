import { createHash } from 'node:crypto'
import datetime from './data/datetime.json' with { type: 'json' }
import glossary from './data/glossary.json' with { type: 'json' }
import names from './data/names.json' with { type: 'json' }
import { findEchoes } from './echo.js'
import { dateRules, findMonths, findTimes, findWeekdays, formatTime, partOfDay } from './datetime.js'

export const GLOSSARY = [
  ...glossary.keepTerms.map(({ term, translations }) => ({ en: term, translations })),
  ...glossary.terms.map(({ en, meaning, translations, senses }) => ({ en, meaning, translations, ...(senses ? { senses } : {}) })),
]

const SENSITIVE = /(?<!\p{L})(president\p{L}*|election|vote|church|mosque|temple|jesus|christ|god|pray(?:er|ers)?|ramadan|eid|easter|diwali|pongal|funeral|memorial|in loving memory|rest in peace|condolences?|obituary)(?!\p{L})/giu
const LONE_MERIDIEM = /^([ap])\.?m\.?$/i
const HOUR_ONLY = /^(\d{1,2})(?:\s?[:.]\s?(\d{2}))?$/

export const hashText = text => createHash('sha256').update(text).digest('hex').slice(0, 16)

function termPattern(term) {
  const body = term.split('{n}').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+').replace(/'/g, "['’]")).join('\\d+')
  return new RegExp(`(?<![\\p{L}\\d])${body}(?![\\p{L}\\d])`, 'iu')
}

const TERM_PATTERNS = GLOSSARY.map(entry => ({ entry, pattern: termPattern(entry.en) }))

export function matchGlossary(layers) {
  const text = layers.map(layer => layer.text.trim()).join(' ')
  return TERM_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ entry }) => entry)
}

/** A phrase such as "Happy Hour" that a language keeps in English. */
export const keptPhrase = (term, language) => /\s/.test(term.en) && term.translations[language].toLowerCase() === term.en.toLowerCase()

function meridiemHour(layers, index) {
  const half = layers[index].text.trim().match(LONE_MERIDIEM)?.[1]
  if (!half) return null
  const near = layers
    .map((layer, position) => ({ match: layer.text.trim().match(HOUR_ONLY), distance: Math.abs(position - index) }))
    .filter(({ match, distance }) => match && distance <= 3 && Number(match[1]) >= 1 && Number(match[1]) <= 12)
    .sort((a, b) => a.distance - b.distance || (b.match[2] ? 1 : 0) - (a.match[2] ? 1 : 0))[0]
  if (!near) return { half: `${half.toUpperCase()}M`, hour: null }
  return { half: `${half.toUpperCase()}M`, hour: (Number(near.match[1]) % 12) + (half.toLowerCase() === 'p' ? 12 : 0) }
}

function sourceText(layer) {
  const text = layer.text.trim()
  return layer.labels.includes('vertical') ? text.replace(/\s+/g, '') : text
}

/** Everything about one template that does not depend on the language. */
export function buildContext({ category, zip, layers }) {
  const found = matchGlossary(layers)
  const echoes = findEchoes(layers)
  const prepared = layers.map((layer, index) => {
    const text = sourceText(layer)
    if (layer.action === 'keep') return { ...layer, text, translate: false }
    const { times } = findTimes(text)
    const terms = found.filter(term => term.en.toLowerCase().split(' ').some(word => text.toLowerCase().includes(word)))
    return { ...layer, text, translate: true, echoOf: echoes[layer.id] ?? null, terms, times, meridiem: meridiemHour(layers, index), stacked: layer.labels.includes('vertical') }
  })
  const all = prepared.map(layer => layer.text).join('\n')
  return {
    category,
    zip,
    layers: prepared,
    glossary: found,
    months: findMonths(all),
    weekdays: findWeekdays(all),
    hasDate: prepared.some(layer => layer.translate && layer.labels.includes('datetime')),
    sensitive: [...new Set([...`${category}\n${all}`.matchAll(SENSITIVE)].map(match => match[0].toLowerCase()))],
    nameOffset: Number.parseInt(hashText(`${category}/${zip}`).slice(0, 6), 16),
  }
}

export function layersFor(context, language) {
  const offset = datetime.languages[language].clock === 'offset6'
  return context.layers.filter(layer => layer.translate && !(offset && layer.meridiem))
}

export function timesFor(layer, language) {
  return (layer.times ?? []).map(time => ({ ...formatTime(time, datetime.languages[language]), source: time.source }))
}

function rotate(list, offset) {
  const start = offset % list.length
  return [...list.slice(start), ...list.slice(0, start)]
}

function meridiemWord(meridiem, rules) {
  if (meridiem.hour === null) return `part of the day for ${meridiem.half}`
  const template = rules.time?.[partOfDay(meridiem.hour)]
  return template ? template.replace('{t}', '').trim() : `part of the day for ${meridiem.hour % 12 || 12} ${meridiem.half}, as one or two words, no digits`
}

/** A word with several senses has an approved translation only when the sense on this poster is known. */
function approvedTerm(term, senses, language) {
  if (!term.senses) return term.translations[language]
  const sense = term.senses[senses?.[term.en]]
  return sense ? (sense.translations ?? term.translations)[language] : null
}

export function languageRules(context, language, ids) {
  const rules = datetime.languages[language]
  const table = names.languages[language]
  const layers = layersFor(context, language).filter(layer => ids.includes(layer.id))
  const times = {}
  for (const layer of layers) {
    if (layer.meridiem) times[layer.id] = [meridiemWord(layer.meridiem, rules)]
    else if (layer.times.length) times[layer.id] = timesFor(layer, language).map(time => `${time.source} => ${time.text}`)
  }
  return {
    layers: ids,
    terms: Object.fromEntries(context.glossary.map(term => [term.en, approvedTerm(term, context.brief?.senses, language)]).filter(([, text]) => text)),
    names: {
      order: table.order,
      male: rotate(table.male, context.nameOffset),
      female: rotate(table.female, context.nameOffset),
      surnameMale: rotate(table.surnameMale, context.nameOffset),
      surnameFemale: rotate(table.surnameFemale, context.nameOffset + 1),
    },
    ...(Object.keys(times).length ? { times } : {}),
    ...(context.hasDate ? { dates: dateRules(rules, context) } : {}),
  }
}

export const allowsMonthNumber = language => datetime.monthNumberAllowed.includes(language)
