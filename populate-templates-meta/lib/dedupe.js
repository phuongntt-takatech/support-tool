import { QuotaExhaustedError } from './gemini.js'

export const RENAME_BATCH_SIZE = 12

export function collectDuplicates({ records, publishedNames = new Map() }) {
  const draftZips = new Set(records.map(record => `${record.collectionKey}/${record.zip}`))
  const byCategory = new Map()
  for (const record of records) {
    if (!record.base?.displayName) continue
    if (!byCategory.has(record.collectionKey)) byCategory.set(record.collectionKey, [])
    byCategory.get(record.collectionKey).push(record)
  }

  const plans = []
  for (const [categoryKey, group] of byCategory) {
    const published = (publishedNames.get(categoryKey) ?? []).filter(item => !draftZips.has(`${categoryKey}/${item.zip}`))
    const publishedKeys = new Set(published.map(item => lower(item.name)))
    const seen = new Set()
    const targets = []

    for (const record of [...group].sort((a, b) => a.zip.localeCompare(b.zip))) {
      const key = lower(record.base.displayName)
      const duplicated = publishedKeys.has(key) || seen.has(key)
      if (!duplicated) seen.add(key)
      else if (!record.diagnostics?.dedupeAttempted) targets.push(record)
    }
    if (!targets.length) continue

    const names = new Map()
    for (const record of group) names.set(lower(record.base.displayName), record.base.displayName)
    for (const item of published) names.set(lower(item.name), item.name)
    plans.push({ categoryKey, categoryTitle: group[0].collectionTitle, taken: [...names.values()], targets })
  }
  return plans
}

export function parseRenames(json, batch, taken, languages) {
  const accepted = new Map()
  const used = new Set(taken)
  for (const item of Array.isArray(json?.renames) ? json.renames : []) {
    const index = Number(item?.id) - 1
    if (!Number.isInteger(index) || index < 0 || index >= batch.length || accepted.has(index)) continue

    const displayName = cleanName(item.displayName)
    const key = lower(displayName)
    if (!displayName || used.has(key)) continue
    used.add(key)

    const translations = {}
    for (const language of languages) {
      const value = item.translations?.[language]
      const text = cleanName(value && typeof value === 'object' ? value.displayName : value)
      if (text) translations[language] = text
    }
    accepted.set(index, { displayName, translations })
  }
  return accepted
}

export function colorFallbackName(record, taken) {
  const color = record.base.colors?.[0]
  const name = record.base.displayName
  if (!color || new RegExp(`\\b${color}\\b`, 'i').test(name)) return null
  const candidate = `${color[0].toUpperCase()}${color.slice(1)} ${name}`
  return taken.has(lower(candidate)) ? null : candidate
}

export async function dedupeNames({ records, publishedNames, languages, rename, log = () => {} }) {
  const summary = { requests: 0, renamed: 0, fallback: 0, unresolved: 0, stoppedByQuota: false }

  for (const plan of collectDuplicates({ records, publishedNames })) {
    const taken = new Set(plan.taken.map(lower))

    for (let start = 0; start < plan.targets.length; start += RENAME_BATCH_SIZE) {
      const batch = plan.targets.slice(start, start + RENAME_BATCH_SIZE)
      let accepted = new Map()
      try {
        summary.requests++
        accepted = parseRenames(await rename({ plan, batch, languages }), batch, taken, languages)
      } catch (error) {
        if (error instanceof QuotaExhaustedError) {
          summary.stoppedByQuota = true
          return summary
        }
        log(`[${plan.categoryTitle}] renaming failed: ${error.message}`)
      }

      for (const [index, record] of batch.entries()) {
        const hit = accepted.get(index)
        const original = record.base.displayName
        if (hit) {
          record.base.displayName = hit.displayName
          for (const [language, name] of Object.entries(hit.translations)) {
            if (record.translations?.[language]) record.translations[language].displayName = name
          }
          taken.add(lower(hit.displayName))
          summary.renamed++
        } else {
          const fallback = colorFallbackName(record, taken)
          if (fallback) {
            record.base.displayName = fallback
            taken.add(lower(fallback))
            summary.fallback++
          } else {
            summary.unresolved++
          }
        }
        record.diagnostics = {
          ...record.diagnostics,
          dedupeAttempted: true,
          ...(record.base.displayName !== original ? { renamedFrom: original } : {}),
        }
      }
    }
  }
  return summary
}

function lower(text) {
  return String(text ?? '').trim().toLowerCase()
}

function cleanName(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}
