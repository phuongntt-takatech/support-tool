const LATIN = 'Latin'
const CYRILLIC = 'Cyrillic'

export const LANGUAGES = {
  es: ['Spanish', LATIN], 'pt-BR': ['Brazilian Portuguese', LATIN], fr: ['French', LATIN], it: ['Italian', LATIN],
  ca: ['Catalan', LATIN], ro: ['Romanian', LATIN], de: ['German', LATIN], nl: ['Dutch', LATIN], da: ['Danish', LATIN],
  sv: ['Swedish', LATIN], no: ['Norwegian Bokmål', LATIN], el: ['Greek', 'Greek'], hu: ['Hungarian', LATIN],
  tr: ['Turkish', LATIN], lt: ['Lithuanian', LATIN],
  pl: ['Polish', LATIN], cs: ['Czech', LATIN], sk: ['Slovak', LATIN], sl: ['Slovenian', LATIN], hr: ['Croatian', LATIN],
  sr: ['Serbian (Cyrillic script)', CYRILLIC], bg: ['Bulgarian', CYRILLIC], ru: ['Russian', CYRILLIC], uk: ['Ukrainian', CYRILLIC],
  mn: ['Mongolian (Cyrillic script)', CYRILLIC], ka: ['Georgian', 'Georgian'], he: ['Hebrew', 'Hebrew'], ar: ['Arabic', 'Arabic'],
  fa: ['Persian', 'Arabic'],
  vi: ['Vietnamese', LATIN], id: ['Indonesian', LATIN], ms: ['Malay', LATIN], sw: ['Swahili', LATIN], am: ['Amharic', 'Ethiopic'],
  hi: ['Hindi', 'Devanagari'], mr: ['Marathi', 'Devanagari'], bn: ['Bengali', 'Bengali'], ta: ['Tamil', 'Tamil'], te: ['Telugu', 'Telugu'],
  th: ['Thai', 'Thai'], ja: ['Japanese', 'Han', 'Hiragana', 'Katakana'], ko: ['Korean', 'Hangul'], 'zh-Hans': ['Simplified Chinese', 'Han'],
}

export const LANGUAGE_CODES = Object.keys(LANGUAGES)
export const LANGUAGE_GROUPS = [LANGUAGE_CODES.slice(0, 15), LANGUAGE_CODES.slice(15, 29), LANGUAGE_CODES.slice(29)]

export const languageName = code => LANGUAGES[code][0]
export const scriptsOf = code => LANGUAGES[code].slice(1)
export const usesLatin = code => LANGUAGES[code][1] === LATIN

const JOINED_SCRIPT = new Set(['ar', 'fa'])
export const canStack = code => !JOINED_SCRIPT.has(code)

export function graphemes(text, language) {
  return [...new Intl.Segmenter(language, { granularity: 'grapheme' }).segment(text)].map(part => part.segment)
}
