import { basename, dirname, join } from 'node:path'
import { encodeKey } from './keys.js'

export function selectPublishable(records, categories) {
  const zipsByCategory = new Map(categories.map(category => [category.key, new Set(category.zips)]))
  const publishable = []
  const skipped = []

  for (const record of records) {
    const zips = zipsByCategory.get(record.collectionKey)
    if (!zips) skipped.push({ collectionKey: record.collectionKey, zip: record.zip, reason: 'category is not in the target tree' })
    else if (!zips.has(record.zip)) skipped.push({ collectionKey: record.collectionKey, zip: record.zip, reason: 'zip is not in the category of the target tree' })
    else publishable.push(record)
  }
  return { publishable, skipped }
}

export function buildUpdates(records, destination) {
  const updates = {}
  for (const record of records) {
    const encodedZip = record.encodedZip || encodeKey(record.zip)
    if (record.base) updates[`${destination.basePath}/${record.collectionKey}/${encodedZip}`] = record.base
    for (const [language, block] of Object.entries(record.translations)) {
      updates[`${destination.translationsPath}/${language}/${record.collectionKey}/${encodedZip}`] = block
    }
  }
  return updates
}

export function estimateBytes(updates) {
  return Buffer.byteLength(JSON.stringify(updates))
}

export function chunkUpdates(updates, maxBytes, destination) {
  const isTranslation = path => path.startsWith(`${destination.translationsPath}/`)
  const entries = Object.entries(updates)
  const ordered = [...entries.filter(([path]) => isTranslation(path)), ...entries.filter(([path]) => !isTranslation(path))]

  const chunks = []
  let current = {}
  let size = 0
  for (const [path, value] of ordered) {
    const cost = Buffer.byteLength(path) + Buffer.byteLength(JSON.stringify(value))
    if (size > 0 && size + cost > maxBytes) {
      chunks.push(current)
      current = {}
      size = 0
    }
    current[path] = value
    size += cost
  }
  if (size > 0) chunks.push(current)
  return chunks
}

export function archivePath(path, label, now = new Date()) {
  const stamp = now.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-')
  return join(dirname(path), 'archive', `${basename(path, '.json')}.${label}-${stamp}.json`)
}
