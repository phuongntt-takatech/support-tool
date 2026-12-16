import { encodeKey } from './keys.js'
import { isSupportedLanguage } from './locales.js'
import { COLORS, MAX_COLORS, MAX_STYLES, ORIENTATIONS, STYLES } from './schema.js'

const FIREBASE_KEY_CHARS = /[.#$\[\]/]/
const MAX_REPORTED_PROBLEMS = 10

export function findDraftProblems(draft, { targets }) {
  if (!draft || draft.formatVersion !== 3 || draft.complete !== true
    || !targets.includes(draft.sourceTarget)
    || !Array.isArray(draft.records) || !Array.isArray(draft.failures)) {
    return ['Invalid or incomplete draft: expected a completed formatVersion 3 draft. If it is unfinished, continue it with generate --resume.']
  }
  return findRecordsProblems(draft.records)
}

export function findRecordsProblems(records) {
  return records.flatMap((record, index) => recordProblems(record, index))
}

export function assertValidDraft(draft, options) {
  const problems = findDraftProblems(draft, options)
  if (!problems.length) return
  const shown = problems.slice(0, MAX_REPORTED_PROBLEMS).map(problem => `  - ${problem}`)
  const more = problems.length > MAX_REPORTED_PROBLEMS ? `\n  ... and ${problems.length - MAX_REPORTED_PROBLEMS} more` : ''
  throw new Error(`Draft is not valid (${problems.length} problem${problems.length === 1 ? '' : 's'}):\n${shown.join('\n')}${more}`)
}

function recordProblems(record, index) {
  if (!isObject(record)) return [`records[${index}] is not an object`]

  const label = `records[${index}] (${record.collectionKey}/${record.zip})`
  const problems = []
  const fail = message => problems.push(`${label}: ${message}`)

  if (!['generate', 'patch'].includes(record.kind)) fail(`unknown kind "${record.kind}"`)
  if (!isNonEmptyString(record.collectionKey) || FIREBASE_KEY_CHARS.test(record.collectionKey)) fail('collectionKey is empty or has characters Firebase forbids')
  if (!isNonEmptyString(record.collectionTitle)) fail('collectionTitle is empty')
  else if (record.collectionKey !== encodeKey(record.collectionTitle)) fail('collectionKey does not match the encoded collectionTitle')
  if (!isNonEmptyString(record.zip)) fail('zip is empty')
  if (!isNonEmptyString(record.encodedZip) || FIREBASE_KEY_CHARS.test(record.encodedZip)) fail('encodedZip is empty or has characters Firebase forbids')
  if (!isObject(record.translations)) fail('translations is not an object')

  if (record.base === undefined) {
    if (record.kind !== 'patch') fail('missing base metadata')
  } else {
    problems.push(...baseProblems(record, label))
  }
  if (isObject(record.translations)) {
    for (const [language, block] of Object.entries(record.translations)) {
      problems.push(...translationProblems(language, block, label))
    }
  }
  return problems
}

function baseProblems(record, label) {
  const base = record.base
  if (!isObject(base)) return [`${label}: base is not an object`]

  const problems = []
  const fail = message => problems.push(`${label}: base ${message}`)

  if (Object.hasOwn(base, 'translations')) fail('must not embed translations')
  if (base.zip !== record.zip) fail('zip differs from the record zip')
  if (base.category !== record.collectionTitle) fail('category differs from the collection title')
  if (!isNonEmptyString(base.displayName)) fail('displayName is empty')
  if (!isEnumList(base.colors, COLORS) || base.colors.length < 1 || base.colors.length > MAX_COLORS) {
    fail(`colors must list 1-${MAX_COLORS} of the agreed colours`)
  }
  if (!isEnumList(base.styles, STYLES) || base.styles.length > MAX_STYLES) {
    fail(`styles must list at most ${MAX_STYLES} of the agreed styles`)
  }
  if (!ORIENTATIONS.includes(base.orientation)) fail('orientation is missing or unknown')
  if (!isStringList(base.tags)) fail('tags must be a list of non-empty strings')
  if (!isStringList(base.searchContent)) fail('searchContent must be a list of non-empty strings')
  if (!Number.isInteger(base.schemaVersion) || base.schemaVersion < 1) fail('schemaVersion is missing')
  return problems
}

function translationProblems(language, block, label) {
  const problems = []
  const fail = message => problems.push(`${label}: translation ${language} ${message}`)

  if (!isSupportedLanguage(language)) {
    fail('uses a language tag that is not supported')
    return problems
  }
  if (!isObject(block)) {
    fail('is not an object')
    return problems
  }
  if (!isNonEmptyString(block.displayName)) fail('has no displayName')
  if (typeof block.category !== 'string') fail('has no category')
  if (!isStringList(block.tags)) fail('tags must be a list of non-empty strings')
  if (!isStringList(block.searchContent)) fail('searchContent must be a list of non-empty strings')
  return problems
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isStringList(value) {
  return Array.isArray(value) && value.every(isNonEmptyString)
}

function isEnumList(value, allowed) {
  return Array.isArray(value) && value.every(item => allowed.includes(item)) && new Set(value).size === value.length
}
