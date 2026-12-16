import { imagePart, textPart } from './gemini.js'
import { languageName } from './locales.js'
import { MAX_STYLES, STYLES } from './schema.js'
import { resolveSearchContent } from './searchContent.js'

const MAX_TAGS = 10
const MAX_SEARCH_CONTENT = 8

const STYLE_GUIDE = {
  modern: 'clean geometric shapes and a contemporary look',
  minimalist: 'sparse layout, plenty of empty space, very few elements',
  elegant: 'refined, thin or serif type, sophisticated and graceful',
  vintage: 'retro or aged look, nostalgic textures and palettes',
  playful: 'fun, cute, cartoon-like and colorful',
  bold: 'heavy type, strong contrast, high visual impact',
  artistic: 'hand-drawn, painterly or expressive illustration',
}

export function buildSystemPrompt({ category, languages = [] }) {
  const styleLines = STYLES.map(style => `    ${style}: ${STYLE_GUIDE[style]}`).join('\n')
  const translationLanguages = Object.fromEntries(languages.map(tag => [tag, languageName(tag) ?? tag]))
  const translationsSection = languages.length
    ? `
- translations: object keyed by these REQUIRED language codes (the language to use is given as the value): ${JSON.stringify(translationLanguages)}. Each value: { "displayName": "...", "category": "...", "tags": [...], "searchContent": [...] }
  · Translate all four fields into that language. The canonical English category is ${JSON.stringify(category)}; translate it too.
  · searchContent: translate each phrase you selected, in the same order and the same count, as an array of plain strings (not objects).
  · Keep proper names, numbers and acronyms as they are. Use the natural capitalization of the language; do not force Title Case.
  · Return {} for a language only if translating is impossible.`
    : ''

  return `You are a metadata generator for poster templates.
You receive a preview image and a numbered list of the text lines found on the poster, largest text first. Output ONLY a JSON object with:
- displayName: short human-friendly name (2-6 words, English, Title Case), distinct from the collection name ${JSON.stringify(category)}. Other templates in the collection look alike, so name one visible detail of THIS poster (main imagery, dominant colour or layout).
- styles: array of AT MOST ${MAX_STYLES} values from ${JSON.stringify(STYLES)}. They describe how the poster LOOKS, never its topic or its colors. Decide from what you see (type, illustration, texture, spacing), not from the topic:
${styleLines}
- tags: array of 6-10 English keywords in lowercase (keep acronyms such as DJ in capitals). The first 4-8 describe subject, purpose and audience; the last 2 are synonyms or closely related terms people might search for. Do not repeat the collection name.
- searchContent: array of 0-${MAX_SEARCH_CONTENT} objects { "id": <line number>, "display": "<the line>" } for the lines a user would realistically type to find this poster, such as "Save The Date", "Happy Chuseok", "Grand Sale 50%".
  · Each phrase names the subject, offer or occasion in 1-5 words. Never a full sentence, a slogan or a single generic word such as "Service".
  · "display" must contain exactly the same words as the line; only letter case and spacing may differ. Use natural capitalization, never all capitals.
  · Skip person names, filler words, specific dates, times, addresses and venues, bare numbers and placeholder text.
  · Return [] if no line qualifies.${translationsSection}

Rules:
- Output raw JSON, no markdown fences, no prose before or after.
- styles MUST be a subset of the list above.
- searchContent ids MUST be line numbers from the list; never invent a line.`
}

export function buildUserText(candidates, { colors = [], orientation = '' } = {}) {
  const facts = [
    colors.length ? `Dominant colours: ${colors.join(', ')}.` : '',
    orientation ? `Orientation: ${orientation}.` : '',
  ].filter(Boolean).join(' ')
  const intro = facts ? `${facts}\n` : ''
  if (!candidates.length) return `${intro}No text lines were found on the poster. Return an empty searchContent array.`
  const lines = candidates.map((candidate, index) => `${index + 1}. [size ${candidate.size}] ${candidate.text}`)
  return `${intro}Text lines found on the poster, largest text first:\n${lines.join('\n')}`
}

export async function generateAIMeta({ gemini, previewBuffer, candidates = [], droppedLines = 0, category, languages = [], colors, orientation }) {
  const { json, model } = await gemini.generateJson({
    parts: [imagePart(previewBuffer, 'image/webp'), textPart(buildUserText(candidates, { colors, orientation }))],
    systemInstruction: buildSystemPrompt({ category, languages }),
    maxOutputTokens: Math.min(8192, Math.max(2048, 2048 + languages.length * 500)),
    temperature: 0.2,
  })
  return { ...sanitize(json, { category, candidates, droppedLines, languages }), model }
}

export async function translateExistingMeta({ gemini, base, languages }) {
  if (!languages?.length) return {}

  const translationLanguages = Object.fromEntries(languages.map(tag => [tag, languageName(tag) ?? tag]))
  const systemInstruction = `You translate poster-template metadata into the requested languages.
The input is a JSON object with English fields { displayName, category, tags, searchContent }.
Output ONLY a JSON object keyed by these REQUIRED language codes (the language to use is given as the value): ${JSON.stringify(translationLanguages)}
Each value is { "displayName": "...", "category": "...", "tags": [...], "searchContent": [...] }.

Rules:
- Translate all four fields for every requested language. Keep the same number and order of tags and searchContent entries.
- Keep proper names, numbers and acronyms as they are. Use the natural capitalization of the language; do not force Title Case.
- Output raw JSON, no markdown fences, no prose.
- Return {} for a language only if translating is impossible.`

  const payload = JSON.stringify({
    displayName: base.displayName ?? '',
    category: base.category ?? '',
    tags: Array.isArray(base.tags) ? base.tags : [],
    searchContent: Array.isArray(base.searchContent) ? base.searchContent : [],
  })

  const { json } = await gemini.generateJson({
    parts: [textPart(payload)],
    systemInstruction,
    maxOutputTokens: Math.min(8192, Math.max(1024, 512 + languages.length * 400)),
    temperature: 0.2,
  })
  const byLanguage = json.translations && typeof json.translations === 'object' ? json.translations : json
  return normalizeTranslations(byLanguage, languages).translations
}

function sanitize(raw, { category, candidates, droppedLines, languages }) {
  const displayName = cleanString(raw.displayName)
  if (!displayName) throw new Error('AI response has no displayName')

  const styles = [...new Set(cleanList(raw.styles, STYLES.length).map(style => style.toLowerCase()))]
    .filter(style => STYLES.includes(style))
    .slice(0, MAX_STYLES)
  const tags = withoutValue(cleanList(raw.tags, MAX_TAGS + 1), category).slice(0, MAX_TAGS)
  const searchContent = resolveSearchContent(raw.searchContent, candidates, { limit: MAX_SEARCH_CONTENT })
  const { translations, missing } = normalizeTranslations(raw.translations, languages)

  return {
    displayName,
    styles,
    tags,
    searchContent: searchContent.values,
    translations,
    diagnostics: {
      droppedLines,
      invalidSearchContent: searchContent.invalidCount,
      displayFallbacks: searchContent.fallbackCount,
      missingLanguages: missing,
    },
  }
}

function normalizeTranslations(raw, languages) {
  const translations = {}
  const missing = []
  for (const language of languages) {
    const block = cleanTranslationBlock(raw?.[language])
    if (block) translations[language] = block
    else missing.push(language)
  }
  return { translations, missing }
}

function cleanTranslationBlock(block) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return null
  const displayName = cleanString(block.displayName ?? block.title)
  if (!displayName) return null
  const category = cleanString(block.category)
  return {
    displayName,
    category,
    tags: withoutValue(cleanList(block.tags, MAX_TAGS + 1), category).slice(0, MAX_TAGS),
    searchContent: cleanList(phrasesOf(block.searchContent), MAX_SEARCH_CONTENT),
  }
}

function cleanString(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function phrasesOf(value) {
  if (!Array.isArray(value)) return value
  return value.map(item => (item && typeof item === 'object' ? item.display ?? item.text ?? item.translation : item))
}

function cleanList(value, limit) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const result = []
  for (const item of value) {
    const text = cleanString(item)
    const key = text.toLowerCase()
    if (!text || seen.has(key)) continue
    seen.add(key)
    result.push(text)
    if (result.length >= limit) break
  }
  return result
}

function withoutValue(list, value) {
  const key = (value ?? '').toLowerCase()
  return key ? list.filter(item => item.toLowerCase() !== key) : list
}

export function buildRenameInstruction(languages) {
  const translationLanguages = Object.fromEntries(languages.map(tag => [tag, languageName(tag) ?? tag]))
  return `You rename poster templates whose display names collide inside one collection.
The input is a JSON object { category, takenNames, rename } where takenNames lists every name already used in the collection and rename lists the templates that need a new name, each as { id, name, colors, orientation, tags, searchContent }.
Output ONLY a JSON object: { "renames": [ { "id": <id>, "displayName": "<new English name>", "translations": { "<language code>": "<name in that language>" } } ] }

Rules:
- Give EVERY item in rename a new name: a synonym or a different way of saying the same thing (2-6 words, English, Title Case). Keep the meaning. Use colors, orientation, tags and phrases only as hints.
- A new name must differ from every name in takenNames and from the other new names.
- translations: REQUIRED language codes (the language to use is given as the value): ${JSON.stringify(translationLanguages)}. Plain strings, natural capitalization of the language, never objects.
- Output raw JSON, no markdown fences, no prose.`
}

export async function requestRenames({ gemini, plan, batch, languages }) {
  const payload = JSON.stringify({
    category: plan.categoryTitle,
    takenNames: plan.taken,
    rename: batch.map((record, index) => ({
      id: index + 1,
      name: record.base.displayName,
      colors: record.base.colors ?? [],
      orientation: record.base.orientation,
      tags: (record.base.tags ?? []).slice(0, 6),
      searchContent: (record.base.searchContent ?? []).slice(0, 3),
    })),
  })
  const { json } = await gemini.generateJson({
    parts: [textPart(payload)],
    systemInstruction: buildRenameInstruction(languages),
    maxOutputTokens: 8192,
    temperature: 0.4,
  })
  return json
}
