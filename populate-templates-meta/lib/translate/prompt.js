import { imagePart, textPart } from '../gemini.js'
import { languageRules, layersFor, timesFor } from './context.js'
import { graphemes, languageName } from './languages.js'

export const PROMPT_VERSION = 2

const TRANSLATE_SYSTEM = `You localize the text of ready-made poster templates for a poster editing app. For each requested language, write what a native-speaking designer would put on this poster. Never translate word by word.

INPUT
- The poster image.
- "layers": every text layer of the poster, in drawing order. "translate": false means the layer stays as it is; use it only to understand the poster. One sentence or name may run over several layers: read them together, then translate each layer in place, so the layers still read well together.
- "languages": for each language, the layers to translate and its approved data.

RULES
1. Natural, short poster wording in the tone of the original (invitation, sale, wedding...). Try not to be much longer than the original.
2. Keep wording, form of address and terminology consistent between the layers of one poster.
3. "lines" is the exact number of lines. Separate lines with \\n and spread the words sensibly over the lines.
4. "protected" parts (phone numbers, web, email, accounts) must appear unchanged, character by character.
5. Keep every number that is in the layer. Use only the digits 0-9. Do not add numbers.
6. "times" gives the approved wording of each time in that layer ("original => wording"). Use exactly those numbers, never your own conversion. You may adapt the words around them to the grammar. For a layer that holds only AM or PM, "times" gives the part of the day to write.
7. "dates" gives the approved month names, weekday names, date patterns and labels. Drop English endings such as ST, ND, RD, TH. If day, month and weekday are in different layers, translate each one in its own layer. Do not correct a date.
8. "terms" are approved translations of common phrases. Use them when the meaning fits, adapting grammar, word order and capital letters.
9. Replace names of ordinary people (also inside sentences, couples, after DJ or MC, with titles) with "names", first names in the order listed, keeping gender. Use a surname only if the original has one, following "order". The same person always gets the same name; different people get different names. Do not replace famous, historical or religious figures, or placeholders such as "Your name".
10. Addresses, streets, hotels, places and companies are translated too, even when they look like sample data: translate the common words (Street, Avenue, Hotel, Hall), and write the proper names in the script of the language, transliterating them where that script is not Latin. Keep numbers. Example "12 Green Lake Street": Indonesian "Jalan Green Lake 12", Russian "ул. Грин-Лейк, 12", Thai "12 ถนนกรีนเลค".
11. Write everything in the script of the language, with no leftover English words and, for scripts other than Latin, no Latin letters. Exceptions: protected parts, Lorem ipsum, and terms whose approved translation is in Latin letters.
12. "stacked": true means the word is written vertically, one character per line. Return the normal word on one line without spaces if possible, the shortest natural one, close to "maxCharacters".
13. Follow the capitals of the original (ALL CAPS stays ALL CAPS) in scripts that have them. Never use capitals in Georgian.
14. Read obvious typos in the original as what was meant.
15. Do not add or drop information and do not explain.

OUTPUT
Only JSON: {"<language code>": {"<layer id>": "<translation>"}}, with exactly the requested languages and layers.`

const REVIEW_SYSTEM = `You check translations of poster templates. You did not write them. For each language and layer, translate the text back into English literally, then judge it against the original poster.

Set "ok" to false only for a real problem: wrong meaning, missing or added information, wrong grammar or spelling, wording a native speaker would not put on such a poster, a register that clashes with the other layers, or text left in another language. English words left in an address count as a problem, and so do proper names left in Latin letters when the language uses another script.

These are intended and are NOT problems:
- names of people replaced by local names of the same gender;
- times written in the local way, as listed in "times" (24-hour clock, or the local way of counting hours in Amharic and Swahili);
- dates in local order, words moved within the poster, corrected typos;
- phone numbers, web and email addresses, and Lorem ipsum left unchanged;
- a sentence that runs over several layers: judge the layers together.

OUTPUT
Only JSON: {"<language code>": {"<layer id>": {"back": "<literal English>", "ok": true, "issue": ""}}}. When "ok" is false, "issue" is one short sentence in Vietnamese saying what is wrong and suggesting a better wording.`

const DECOR_SYSTEM = `You look at one poster template and decide, for every text layer in "judge", whether it is content or decoration. The poster will be offered in many languages: content gets translated, decoration stays exactly as it is, like a part of the drawing.

Ask yourself: if this text were removed, would a reader lose any information or message?

DECORATION: text that works as part of the artwork and tells the reader nothing new. Usually it is small, faint, or drawn onto an object or ornament (a lantern, a tag, a stamp, a pattern, a border, a mock logo on a product), and the poster says the same thing elsewhere or does not need it. Example: a New Year invitation with a title, wishes, date and address, where a small vertical "party" is written on a hanging lantern: that word is decoration. The same word as the title, or as a line the reader is meant to read, is content.

CONTENT, always:
- titles, greetings, slogans, offers, prices, dates, times, places, names, contacts, calls to action;
- placeholders the user fills in, such as "Your name", "Your logo" or "Text here";
- a part of a sentence or phrase that continues in another layer (read neighbouring layers together: "BIG" + "SALE");
- labels that explain something ("Free entry", "Up to", "Hospitals");
- a copy of a text that is content, such as a shadow or echo of the title: both must change together.

Being small, vertical, rotated or in a decorative font does not make a text decoration. Judge its role in the picture. A vertical or rotated word can be the title. When you are not sure, answer "content".

INPUT
- The poster image, if there is one.
- "layers": all text layers. "size" is the text height compared with the largest text (100). "left" and "top" are the position of the layer's corner in percent of the poster. "angle" is the rotation in degrees, "opacity" is in percent.
- "judge": the layer ids to decide.

OUTPUT
Only JSON: {"<layer id>": {"role": "content" or "decoration", "reason": "<one short sentence in Vietnamese>"}}, with exactly the ids in "judge".`

export function decorRequest({ context, poster, ids }) {
  const largest = Math.max(0, ...context.layers.map(layer => layer.look?.size ?? 0))
  const percent = value => Math.round(value * 100)
  const layers = context.layers.filter(layer => layer.text).map(({ id, text, look }) => ({
    id,
    text,
    ...(look && largest ? { size: percent(look.size / largest) } : {}),
    ...(look?.left != null && look.top != null ? { left: percent(look.left), top: percent(look.top) } : {}),
    ...(look?.angle ? { angle: look.angle } : {}),
    ...(look && look.opacity < 1 ? { opacity: percent(look.opacity) } : {}),
  }))
  const parts = poster ? [imagePart(poster, 'image/webp')] : []
  parts.push(textPart(JSON.stringify({ category: context.category, layers, judge: ids })))
  return { systemInstruction: DECOR_SYSTEM, parts, maxOutputTokens: 65536 }
}

function describeLayer(layer) {
  if (!layer.translate) return { id: layer.id, text: layer.text, translate: false }
  return {
    id: layer.id,
    text: layer.text,
    ...(layer.stacked ? { stacked: true, maxCharacters: Math.floor(graphemes(layer.text, 'en').length * 1.5) } : { lines: layer.lines }),
    ...(layer.protectedParts.length ? { protected: layer.protectedParts } : {}),
  }
}

/** targets: { <language>: [layer ids] }; corrections: { <language>: { <layer id>: { previous, problems } } } */
export function translateRequest({ context, preview, targets, corrections }) {
  const languages = Object.fromEntries(Object.entries(targets).map(([language, ids]) => [
    language, { name: languageName(language), ...languageRules(context, language, ids) },
  ]))
  const payload = { category: context.category, layers: context.layers.map(describeLayer), languages }
  const parts = []
  if (preview) parts.push(imagePart(preview, 'image/webp'))
  parts.push(textPart(JSON.stringify(payload)))
  if (corrections) {
    parts.push(textPart(`Your previous answer broke some rules. Translate only the requested layers again and fix these problems:\n${JSON.stringify(corrections)}`))
  }
  return { systemInstruction: TRANSLATE_SYSTEM, parts, maxOutputTokens: 65536 }
}

/** translations: { <language>: { <layer id>: text } } */
export function reviewRequest({ context, translations }) {
  const languages = Object.fromEntries(Object.entries(translations).map(([language, texts]) => {
    const times = Object.fromEntries(layersFor(context, language)
      .filter(layer => texts[layer.id] !== undefined && layer.times.length)
      .map(layer => [layer.id, timesFor(layer, language).map(time => `${time.source} => ${time.text}`)]))
    return [language, { name: languageName(language), translations: texts, ...(Object.keys(times).length ? { times } : {}) }]
  }))
  const original = context.layers.map(({ id, text, translate }) => ({ id, text, ...(translate ? {} : { translate: false }) }))
  return {
    systemInstruction: REVIEW_SYSTEM,
    parts: [textPart(JSON.stringify({ category: context.category, original, languages }))],
    maxOutputTokens: 65536,
  }
}
