import { imagePart, textPart } from '../gemini.js'
import { phrasesFor } from './brief.js'
import { languageRules, layersFor, timesFor } from './context.js'
import { echoInContext } from './echo.js'
import { graphemes, languageName } from './languages.js'

export const PROMPT_VERSION = 6

const TRANSLATE_SYSTEM = `You localize the text of ready-made poster templates for a poster editing app. For each requested language, write what a native-speaking designer would put on this poster. Never translate word by word.

INPUT
- The poster image.
- "layers": every text layer of the poster, in drawing order. "translate": false means the layer stays as it is; use it only to understand the poster. "meaning" says what an ambiguous text means on this poster.
- "occasion" and "tone": what the poster is for and how it speaks.
- "phrases": layers that a reader reads as one phrase, in reading order, with its meaning.
- "languages": for each language, the layers to translate and its approved data.

RULES
1. Natural, short poster wording in the tone of the original (invitation, sale, wedding...). Try not to be much longer than the original.
2. Keep wording, form of address and terminology consistent between the layers of one poster.
2a. PHRASES: first translate the whole phrase as a native speaker would say it on this kind of poster, then divide that wording over its layers in reading order. Read one after the other, the layers must form that correct, natural phrase: agreement, articles, prepositions and word order must fit across the layers. Every idea of the original appears exactly once. Never add an idea that is not there (such as "happy", "romantic" or "special") to fill a layer, and never say the same idea twice.
2b. Keep the main word of the phrase in the layer that has it in the original when the phrase stays natural, because that layer is the large one that people read first. Try this before any other division. If the language has no word for a small layer such as "The", "of" or "and", divide the phrase differently so that every layer holds a real part of it. Example "The" + "WEDDING" + "Celebration": French "La" + "FÊTE" + "de Mariage", Vietnamese "Tiệc" + "CƯỚI" + "Chúng mình" ("our wedding party", with the wedding word in the large layer). An article, or a possessive such as "our", is allowed; a new idea is not.
2d. When the language has no articles and a layer seems to be left over, use such a possessive or split the wording at another place. Never fill the layer with a noun like "day", "ceremony" or "event", and never cut one idea into two joined by "and". Example "The" + "BIRTHDAY" + "Celebration" in Polish: "Nasze" + "URODZINOWE" + "Przyjęcie" is right; "Dzień" + "URODZIN" + "i Przyjęcie" ("day of the birthday and reception") is wrong, because the original has neither "day" nor "and".
2e. SENTENCES, wishes and slogans: take the message, put the English sentence aside, and write what a copywriter of that language would write for this occasion. Replace English figures of speech and verbs that sound translated by the usual expression, and read the result aloud: if it sounds like a translation, write it again. Example in Vietnamese: "Love is in the air" is "Tình yêu ngập tràn", not "Tình yêu ở trong không khí"; "Make memories that last a lifetime" is "Lưu giữ kỷ niệm trọn đời", not "Tạo ra những ký ức kéo dài cả đời". The message itself stays complete.
2f. Layers with "rewrite": true hold sentences. Work in two steps and return both. First "draft:<layer id>": the complete meaning as running text on one line. Then "<layer id>": the final text. For the final text, look only at your draft, not at the English, find every expression that a native speaker would not use in a greeting card or on a poster, and replace it. Usual signs are a literal verb ("celebrate the moments", "embrace the days"), an abstract subject that acts like a person, and a relative clause copied from English. Only then divide it over the lines, at natural pauses. The final text must differ from the draft when the draft still sounds translated.
2c. "fixed" lists layers of the same phrase that are already translated and stay as they are: complete the phrase around them.
2g. "done" lists other layers of the poster that are already translated and stay as they are: use the same form of address and the same words for the same things. Never return them.
3. "lines" is the exact number of lines. Separate lines with \\n and spread the words sensibly over the lines.
4. "protected" parts (phone numbers, web, email, accounts, street addresses) must appear unchanged, character by character.
5. Keep every number that is in the layer. Use only the digits 0-9. Do not add numbers.
6. "times" gives the approved wording of each time in that layer ("original => wording"). Use exactly those numbers, never your own conversion. You may adapt the words around them to the grammar. For a layer that holds only AM or PM, "times" gives the part of the day to write.
7. "dates" gives the approved month names, weekday names, date patterns and labels. Drop English endings such as ST, ND, RD, TH. If day, month and weekday are in different layers, translate each one in its own layer. Do not correct a date.
8. "terms" are approved translations of common phrases. Use them when the meaning fits this poster, adapting grammar, word order and capital letters. The phrase as a whole comes first: do not force a term into it.
9. Replace names of ordinary people (also inside sentences, couples, after DJ or MC, with titles) with "names", first names in the order listed, keeping gender. Use a surname only if the original has one, following "order". The same person always gets the same name; different people get different names. Do not replace famous, historical or religious figures, or placeholders such as "Your name".
10. Street addresses stay exactly as in the original in every language and script: house number, street, district, city, state and postcode, with the same spelling, capitals and order. Translate only the words around them, such as "Location:" or "Add:". Names of places that are not part of a street address (hotel, hall, church, company) are translated: translate the common words and write the proper names in the script of the language. Example "Venue: Lotus Hall, 12 Green Lake Street": Vietnamese "Địa điểm: Sảnh Lotus, 12 Green Lake Street".
11. Write everything in the script of the language, with no leftover English words and, for scripts other than Latin, no Latin letters. Exceptions: protected parts, street addresses, Lorem ipsum, and terms whose approved translation is in Latin letters.
12. "stacked": true means the word is written vertically, one character per line. Return the normal word on one line without spaces if possible, the shortest natural one, close to "maxCharacters".
13. Follow the capitals of the original (ALL CAPS stays ALL CAPS) in scripts that have them. Never use capitals in Georgian.
14. Read obvious typos in the original as what was meant.
15. Do not add or drop information and do not explain.

OUTPUT
Only JSON: {"<language code>": {"<phrase id>": "<the whole phrase>", "<layer id>": "<translation>"}}, with exactly the requested languages and layers. For each language write its phrases first, then the layers, with each draft directly before its layer.`

const SEVERAL_POSTERS = `

SEVERAL POSTERS
This request holds more than one poster. Each poster has its own image, followed by its own JSON with "poster" as its name. Treat every poster as a separate job: its texts, tone, names and languages belong to that poster only. A layer id such as "Text_1" is a different text on every poster.
The output has one more level: {"<poster>": {"<language code>": {"<phrase id>": "<the whole phrase>", "<layer id>": "<translation>"}}}, with every poster of the request.`

const REVIEW_SYSTEM = `You check translations of poster templates. You did not write them. For each language and layer, translate the text back into English literally, then judge it against the original poster.

Set "ok" to false only for a real problem that you would ask a colleague to correct before printing, and use the same standard for every language. A different but equally good wording is not a problem. Real problems are: wrong meaning, missing or added information, wrong grammar or spelling, wording a native speaker would not put on such a poster, a register that clashes with the other layers, or text left in another language. A sentence that copies the English word order or figures of speech and sounds translated is a problem too, even when its meaning is right. Judge every text by what it means on this poster ("occasion", "meaning"), not by the dictionary.

"phrases" are layers that a reader reads as one phrase, already joined. Translate each one back as a whole and judge it as a whole. It is a problem only when the joined phrase is not grammatical or natural, says an idea the original does not have, misses one or repeats one. Which layer holds which word is not a problem. Example: "The WEDDING Celebration" translated so that it reads "Ceremony WEDDING Happiness" is wrong, because "happiness" was added; "Le MARIAGE Célébration" is wrong, because it is not a grammatical French phrase. Before you answer "ok" for a phrase, compare its ideas with the original one by one: a noun such as "day", "ceremony" or "event" that the original does not have, or one idea cut into two joined by "and" ("Day of the WEDDING and Celebration"), is an added idea and is wrong. Judge a layer of a phrase on its own only for spelling; put problems of meaning at the phrase. Answer for every layer and every phrase.

"protected" parts, including street addresses, must be exactly as in the original, in every language and script: it is a problem when one was translated, transliterated or changed. Other names of places left in Latin letters are a problem when the language uses another script.

These are intended and are NOT problems:
- names of people replaced by local names of the same gender;
- times written in the local way, as listed in "times" (24-hour clock, or the local way of counting hours in Amharic and Swahili);
- dates in local order, corrected typos;
- a possessive ("our", "their") or "this" where the original has "The", in any language, whether or not that language has articles;
- words of a phrase divided differently over its layers, also when another word is now in capitals or in the large layer. Never compare such a layer with the English word of the same layer;
- protected parts (street addresses, phone numbers, web, email) and Lorem ipsum left in Latin letters;
- a sentence that runs over several layers: judge the layers together.

OUTPUT
Only JSON: {"<language code>": {"<layer id or phrase id>": {"back": "<literal English>", "ok": true, "issue": ""}}}. When "ok" is false, "issue" is one short sentence in Vietnamese saying what is wrong and suggesting a better wording.`

const READ_SYSTEM = `You prepare one poster template for translation into many languages. Look at the poster the way a reader does, then do two tasks.

TASK 1. UNDERSTAND THE POSTER
- "occasion": what the poster is for and who reads it, in English, specific ("wedding invitation for guests").
- "tone": how it speaks, in English, a few words.
- "summary": the same for a Vietnamese reviewer, one or two short sentences in Vietnamese.
- "phrases": designers often split one title or sentence over several layers. List every group of layers that a reader reads as one phrase, with the layer ids in reading order (use the picture and the positions, not the order of the list) and its meaning in English. Example: "The" + "WEDDING" + "Celebration" is one phrase, meaning "the party for this wedding". Only group layers that need each other to be understood or to be grammatical. Separate statements, dates, names, addresses and contacts are not grouped with each other.
- "meanings": for each layer whose words could be translated in different ways, what it means here, in English ("celebration" at a wedding is the reception, at a graduation it is celebrating the success). Leave out layers that are clear.
- "addresses": for each layer that contains a street address, the address copied character by character from the layer: house number, street, district, city, state, postcode. Without a label such as "Location:", without a date or time, and without the name of a venue. Leave out layers without a street address.
- "senses": for each word in "choices", the key of the sense used on this poster. Leave it out if none fits.

TASK 2. CONTENT OR DECORATION
For every layer in "judge", decide whether it is content or decoration. Content gets translated, decoration stays exactly as it is, like a part of the drawing.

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
- "judge": the layer ids to decide in task 2. It may be empty.
- "choices": words with several senses, if any.

OUTPUT
Only JSON: {"occasion": "", "tone": "", "summary": "", "phrases": [{"layers": ["<layer id>"], "meaning": ""}], "meanings": {"<layer id>": ""}, "addresses": {"<layer id>": ""}, "senses": {"<word>": "<key>"}, "decor": {"<layer id>": {"role": "content" or "decoration", "reason": "<one short sentence in Vietnamese>"}}}. "decor" has exactly the ids in "judge".`

export function readRequest({ context, poster, judge }) {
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
  const choices = Object.fromEntries(context.glossary.filter(term => term.senses)
    .map(term => [term.en, Object.fromEntries(Object.entries(term.senses).map(([key, { meaning }]) => [key, meaning]))]))
  parts.push(textPart(JSON.stringify({ category: context.category, layers, judge, ...(Object.keys(choices).length ? { choices } : {}) })))
  return { systemInstruction: READ_SYSTEM, parts, maxOutputTokens: 65536 }
}

function describePoster({ category, brief, phrases = [] }) {
  return {
    category,
    ...(brief ? { occasion: brief.occasion, tone: brief.tone } : {}),
    ...(phrases.length ? { phrases: phrases.map(({ id, layers, text, meaning }) => ({ id, layers, text, meaning })) } : {}),
  }
}

/** Sentences come out stiff when they are translated straight into their lines, so AI drafts them first. */
const REWRITE_WORDS = 7

export function needsRewrite(layer) {
  if (layer.stacked) return false
  const own = layer.protectedParts.reduce((text, part) => text.replace(part, ' '), layer.text)
  return own.split(/[.!?]|\n(?=[^\n:]{1,20}:)/).some(part => !/\d|:/.test(part) && (part.match(/[\p{L}'’]+/gu) ?? []).length >= REWRITE_WORDS)
}

function describeLayer(layer, meaning) {
  if (!layer.translate) return { id: layer.id, text: layer.text, translate: false }
  return {
    id: layer.id,
    text: layer.text,
    ...(meaning ? { meaning } : {}),
    ...(needsRewrite(layer) ? { rewrite: true } : {}),
    ...(layer.stacked ? { stacked: true, maxCharacters: Math.floor(graphemes(layer.text, 'en').length * 1.5) } : { lines: layer.lines }),
    ...(layer.protectedParts.length ? { protected: layer.protectedParts } : {}),
  }
}

/** targets: { <language>: [layer ids] }; textOf(language, id): saved translation or undefined; corrections: { <language>: { <layer id>: { previous, problems } } } */
export function translateRequest(poster) {
  const parts = translateParts(poster)
  if (poster.corrections) parts.push(correctionPart(poster.corrections))
  return { systemInstruction: TRANSLATE_SYSTEM, parts, maxOutputTokens: 65536 }
}

export const posterName = index => `P${index + 1}`

/** posters: a list of what translateRequest takes. The answer has the poster names as its first level. */
export function translateTogetherRequest(posters) {
  const parts = posters.flatMap((poster, index) => translateParts(poster, posterName(index)))
  const corrections = Object.fromEntries(posters.map((poster, index) => [posterName(index), poster.corrections]).filter(([, value]) => value))
  if (Object.keys(corrections).length) parts.push(correctionPart(corrections))
  return { systemInstruction: TRANSLATE_SYSTEM + SEVERAL_POSTERS, parts, maxOutputTokens: 65536 }
}

const correctionPart = corrections => textPart(`Your previous answer broke some rules. Translate only the requested layers again and fix these problems:\n${JSON.stringify(corrections)}`)

function translateParts({ context, preview, targets, textOf = () => undefined }, name) {
  const fixedFor = (language, ids) => Object.fromEntries(phrasesFor(context, language).filter(phrase => phrase.layers.some(id => ids.includes(id)))
    .flatMap(phrase => phrase.layers.filter(id => !ids.includes(id)).map(id => [id, textOf(language, id)])).filter(([, text]) => text))
  const languages = Object.fromEntries(Object.entries(targets).map(([language, ids]) => {
    const fixed = fixedFor(language, ids)
    const done = Object.fromEntries(layersFor(context, language).filter(({ id }) => !ids.includes(id) && !fixed[id] && !echoInContext(context, id)).map(({ id }) => [id, textOf(language, id)]).filter(([, text]) => text))
    return [language, {
      name: languageName(language), ...languageRules(context, language, ids),
      ...(Object.keys(fixed).length ? { fixed } : {}), ...(Object.keys(done).length ? { done } : {}),
    }]
  }))
  const payload = { ...(name ? { poster: name } : {}), ...describePoster(context), layers: context.layers.filter(layer => !echoInContext(context, layer.id)).map(layer => describeLayer(layer, context.brief?.meanings[layer.id])), languages }
  const parts = []
  if (preview) parts.push(imagePart(preview, 'image/webp'))
  parts.push(textPart(JSON.stringify(payload)))
  return parts
}

/** translations: { <language>: { <layer id>: text } }; phrases: { <language>: { <phrase id>: joined text } } */
export function reviewRequest({ context, translations, phrases = {} }) {
  const languages = Object.fromEntries(Object.entries(translations).map(([language, texts]) => {
    const times = Object.fromEntries(layersFor(context, language)
      .filter(layer => texts[layer.id] !== undefined && layer.times.length)
      .map(layer => [layer.id, timesFor(layer, language).map(time => `${time.source} => ${time.text}`)]))
    return [language, { name: languageName(language), translations: texts, ...(Object.keys(phrases[language] ?? {}).length ? { phrases: phrases[language] } : {}), ...(Object.keys(times).length ? { times } : {}) }]
  }))
  const original = context.layers.filter(({ id }) => !echoInContext(context, id)).map(({ id, text, translate, protectedParts }) => ({
    id, text, ...(context.brief?.meanings[id] ? { meaning: context.brief.meanings[id] } : {}), ...(translate ? (protectedParts.length ? { protected: protectedParts } : {}) : { translate: false }),
  }))
  return {
    systemInstruction: REVIEW_SYSTEM,
    parts: [textPart(JSON.stringify({ ...describePoster(context), original, languages }))],
    maxOutputTokens: 65536,
  }
}
