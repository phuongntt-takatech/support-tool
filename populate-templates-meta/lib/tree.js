import { assertUniqueKeys, encodeKey } from './keys.js'

export function listCategories(tree, { only = '', skip = new Set() } = {}) {
  const entries = Array.isArray(tree) ? tree : Object.values(tree ?? {})
  const categories = entries.filter(entry => entry && typeof entry === 'object')

  for (const category of categories) {
    if (typeof category.title !== 'string' || !category.title.trim()) {
      throw new Error('A category in the template tree has no title.')
    }
  }
  assertUniqueKeys(categories.map(category => category.title), 'category')

  const result = []
  for (const category of categories) {
    const title = category.title
    const key = encodeKey(title)
    if (only && only !== title && only !== key) continue
    if (skip.has(title) || skip.has(key)) continue

    const zips = []
    const duplicates = []
    const seen = new Set()
    for (const zip of Array.isArray(category.templates) ? category.templates : []) {
      if (typeof zip !== 'string' || !zip) continue
      if (seen.has(zip)) {
        duplicates.push(zip)
        continue
      }
      seen.add(zip)
      zips.push(zip)
    }
    assertUniqueKeys(zips, `zip in "${title}"`)
    result.push({ key, title, zips, duplicates })
  }
  return result
}
