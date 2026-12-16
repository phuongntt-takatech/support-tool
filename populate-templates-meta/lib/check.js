import { encodeKey } from './keys.js'

export function checkConsistency({ categories, base = {}, translations = {}, languages }) {
  const categoriesByKey = new Map(categories.map(category => [category.key, category]))
  const orphans = []
  const missing = []
  const coverage = Object.fromEntries(languages.map(language => [language, { have: 0, total: 0 }]))
  let entries = 0

  for (const [categoryKey, zips] of Object.entries(base ?? {})) {
    const category = categoriesByKey.get(categoryKey)
    for (const [entryKey, meta] of Object.entries(zips ?? {})) {
      entries++
      const zip = typeof meta?.zip === 'string' ? meta.zip : null
      if (!category) {
        orphans.push({ categoryKey, entryKey, zip, reason: 'category is not in the tree' })
        continue
      }
      if (meta?.category !== undefined && meta.category !== category.title) {
        orphans.push({ categoryKey, entryKey, zip, reason: `category field "${meta.category}" differs from the tree title "${category.title}"` })
        continue
      }
      const inTree = zip ? category.zips.includes(zip) : category.zips.some(name => encodeKey(name) === entryKey)
      if (!inTree) {
        orphans.push({ categoryKey, entryKey, zip, reason: 'zip is not in the tree' })
        continue
      }
      for (const language of languages) {
        coverage[language].total++
        if (translations?.[language]?.[categoryKey]?.[entryKey]) coverage[language].have++
      }
    }
  }

  let templates = 0
  for (const category of categories) {
    const entriesInCategory = Object.entries(base?.[category.key] ?? {})
    for (const zip of category.zips) {
      templates++
      const found = entriesInCategory.some(([entryKey, meta]) => (meta?.zip ?? null) === zip || entryKey === encodeKey(zip))
      if (!found) missing.push({ category: category.title, zip })
    }
  }

  return { templates, entries, orphans, missing, coverage }
}
