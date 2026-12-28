import { hashText, layersFor } from './context.js'
import { unstack } from './verify.js'

const NO_SPACES = ['ja', 'zh-Hans', 'th']
const judged = layer => layer.translate || layer.decorated
const clean = value => (typeof value === 'string' ? value.trim().slice(0, 300) : '')

export const briefHash = context => hashText(context.layers.filter(judged).map(layer => `${layer.id}\n${layer.text}`).join('\n\n'))

/** One layer alone needs no reading order; the translator sees the poster anyway. */
export const needsBrief = (context, draft) => context.layers.filter(judged).length > 1 && draft?.brief?.hash !== briefHash(context)

const sensesOf = context => context.glossary.filter(term => term.senses)

/** Keeps what is usable in the answer: a layer belongs to one phrase at most. */
export function readBrief({ context, answer, model, at }) {
  const known = new Set(context.layers.filter(judged).map(layer => layer.id))
  const used = new Set()
  const phrases = []
  for (const phrase of Array.isArray(answer.phrases) ? answer.phrases : []) {
    const layers = Array.isArray(phrase?.layers) ? phrase.layers : []
    if (layers.length < 2 || new Set(layers).size !== layers.length || layers.some(id => !known.has(id) || used.has(id))) continue
    layers.forEach(id => used.add(id))
    phrases.push({ layers, meaning: clean(phrase.meaning) })
  }
  const pick = (source, test) => Object.fromEntries(Object.entries(source && typeof source === 'object' ? source : {}).filter(([key, value]) => test(key, value)))
  return {
    occasion: clean(answer.occasion),
    tone: clean(answer.tone),
    summary: clean(answer.summary),
    phrases,
    meanings: pick(answer.meanings, (id, value) => known.has(id) && clean(value)),
    senses: pick(answer.senses, (en, value) => sensesOf(context).some(term => term.en === en && Object.hasOwn(term.senses, value))),
    hash: briefHash(context), model, at,
  }
}

export function applyBrief(context, draft) {
  const brief = draft?.brief?.hash === briefHash(context) ? draft.brief : null
  const layers = new Map(context.layers.map(layer => [layer.id, layer]))
  context.brief = brief
  context.phrases = (brief?.phrases ?? [])
    .map(phrase => ({ ...phrase, layers: phrase.layers.filter(id => layers.get(id)?.translate) }))
    .filter(phrase => phrase.layers.length > 1)
    .map(phrase => ({ ...phrase, id: `phrase:${phrase.layers.join('+')}`, text: phrase.layers.map(id => layers.get(id).text.replace(/\s+/g, ' ')).join(' ') }))
}

export function phrasesFor(context, language) {
  const ids = new Set(layersFor(context, language).map(layer => layer.id))
  return (context.phrases ?? []).filter(phrase => phrase.layers.every(id => ids.has(id)))
}

/** The phrases of a saved draft as a reader sees them in one language. */
export function readPhrases(draft, language) {
  const entry = draft.languages[language]
  return (draft.brief?.phrases ?? []).flatMap(({ layers, meaning }) => {
    const ids = layers.filter(id => draft.source[id]?.action === 'translate')
    if (ids.length < 2 || ids.some(id => !entry.layers[id])) return []
    const id = `phrase:${ids.join('+')}`
    const text = ids.map(item => {
      const value = entry.layers[item].text
      return (draft.source[item].stacked ? unstack(value) : value).replace(/\s+/g, ' ').trim()
    }).join(NO_SPACES.includes(language) ? '' : ' ')
    const review = entry.phrases?.[id]?.text === text ? entry.phrases[id] : null
    return [{ id, layers: ids, meaning, text, review, edited: ids.some(item => entry.layers[item].edited) }]
  })
}

export const doubtedPhrases = (draft, language) => readPhrases(draft, language).filter(phrase => phrase.review?.ok === false)

export function phraseDoubt(draft, language, id) {
  return doubtedPhrases(draft, language).find(phrase => phrase.layers.includes(id)) ?? null
}
