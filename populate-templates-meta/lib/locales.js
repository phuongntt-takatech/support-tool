const LANGUAGES = [
  { tag: 'es', android: 'es', name: 'Latin American Spanish' },
  { tag: 'ar', android: 'ar', name: 'Modern Standard Arabic' },
  { tag: 'id', android: 'in', name: 'Indonesian' },
  { tag: 'fa', android: 'fa', name: 'Persian (Farsi)' },
  { tag: 'pt-BR', android: 'pt', name: 'Brazilian Portuguese' },
  { tag: 'hi', android: 'hi', name: 'Hindi' },
  { tag: 'bn', android: 'bn', name: 'Bengali' },
  { tag: 'am', android: 'am', name: 'Amharic' },
  { tag: 'fr', android: 'fr', name: 'French' },
  { tag: 'tr', android: 'tr', name: 'Turkish' },
  { tag: 'ms', android: 'ms', name: 'Malay' },
  { tag: 'ru', android: 'ru', name: 'Russian' },
  { tag: 'de', android: 'de', name: 'German' },
  { tag: 'uk', android: 'uk', name: 'Ukrainian' },
  { tag: 'vi', android: 'vi', name: 'Vietnamese' },
  { tag: 'ja', android: 'ja', name: 'Japanese' },
  { tag: 'ko', android: 'ko', name: 'Korean' },
  { tag: 'zh-Hans', android: 'zh', name: 'Simplified Chinese' },
]

const BY_TAG = new Map(LANGUAGES.map(language => [language.tag, language]))
const LEGACY_ANDROID_CODES = { in: 'id', iw: 'he', ji: 'yi' }
const TRADITIONAL_CHINESE_REGIONS = new Set(['tw', 'hk', 'mo'])

export const DEFAULT_LANGUAGES = LANGUAGES.map(language => language.tag)

export function isSupportedLanguage(tag) {
  return BY_TAG.has(tag)
}

export function languageName(tag) {
  return BY_TAG.get(tag)?.name
}

export function toAndroidCode(tag) {
  return BY_TAG.get(tag)?.android
}

export function fromAndroidCode(code) {
  if (typeof code !== 'string') return null
  const parts = code.trim().toLowerCase().replace(/_/g, '-').split('-').filter(Boolean)
  if (!parts.length) return null

  const language = LEGACY_ANDROID_CODES[parts[0]] ?? parts[0]
  const subtags = parts.slice(1)

  if (language === 'zh') {
    const traditional = subtags.includes('hant') || subtags.some(subtag => TRADITIONAL_CHINESE_REGIONS.has(subtag))
    return traditional ? null : 'zh-Hans'
  }
  if (language === 'pt') return 'pt-BR'
  return BY_TAG.has(language) ? language : null
}

export function parseLanguageList(raw) {
  const text = (raw ?? '').trim()
  if (!text) return [...DEFAULT_LANGUAGES]
  if (text.toLowerCase() === 'none') return []

  const tags = []
  for (const item of text.split(',')) {
    const tag = item.trim()
    if (!tag) continue
    if (!BY_TAG.has(tag)) {
      throw new Error(`Unsupported language "${tag}". Use one of: ${DEFAULT_LANGUAGES.join(', ')}.`)
    }
    if (!tags.includes(tag)) tags.push(tag)
  }
  return tags
}
