import { readPhrases } from './brief.js'
import { GLOSSARY, layersFor } from './context.js'
import { copyToEchoes, echoOf, withoutEchoes } from './echo.js'
import names from './data/names.json' with { type: 'json' }
import { needsRetry, unstack, verifyLayer } from './verify.js'

/** Wording of an older prompt is not used again. */
const OLDEST_PROMPT = 5
const NO_SPACES = ['ja', 'zh-Hans', 'th']
const LONE_MERIDIEM = /^[ap]\.?m\.?$/i
const SENSES = GLOSSARY.filter(term => term.senses).map(term => term.en)

const LINKS = 'a an the to of for from with and or at in on by our your my is are'.split(' ')
const WEAK = new Set([...LINKS, ...'up off extra only now all new more get save free us you we be'.split(' ')])

/** Text whose translation depends on the layers next to it: "OFF" is another word after "50%" than after "EXTRA". */
export function isFragment(text) {
  if (/\d\s*%/.test(text) && /\boff\b/i.test(text)) return false
  const words = text.toLowerCase().match(/[\p{L}\p{M}'’]+/gu) ?? []
  const endsOpen = LINKS.includes(words.at(-1)) && /\p{L}[^\p{L}\d]*$/u.test(text)
  const spelled = words.every(word => /^[a-z]$/.test(word))
  return words.length < 2 || spelled || words.every(word => WEAK.has(word)) || endsOpen || ['and', 'or', 'of'].includes(words[0]) || /^\s*&|&\s*$/.test(text)
}

const namePatterns = new Map()
function hasSampleName(text, language) {
  if (!namePatterns.has(language)) {
    const { male, female, surnameMale, surnameFemale } = names.languages[language]
    const list = [...male, ...female, ...surnameMale, ...surnameFemale].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
    namePatterns.set(language, new RegExp(NO_SPACES.includes(language) ? list : `(?<![\\p{L}\\p{M}])(?:${list})(?![\\p{L}\\p{M}])`, 'iu'))
  }
  return namePatterns.get(language).test(text)
}

function divide(draft) {
  const translated = id => draft.source[id]?.action === 'translate'
  const phrases = (draft.brief?.phrases ?? []).map(({ layers }) => withoutEchoes(layers.filter(translated), id => echoOf(draft, id))).filter(ids => ids.length > 1)
  const joined = new Set(phrases.flat())
  const singles = Object.keys(draft.source).filter(id => translated(id) && !joined.has(id) && !echoOf(draft, id)).map(id => [id])
  return { phrases, singles }
}

/** Fragments an older version took over from another poster. They are translated again, except what a person corrected. */
export function wronglyReused(draft, language) {
  const layers = draft.languages[language]?.layers ?? {}
  return divide(draft).singles.flat().filter(id => layers[id]?.reused && !layers[id].edited && isFragment(draft.source[id].text))
}

/** The parts of a poster that can be taken over as a whole: a phrase with all its layers, or a layer that makes sense on its own. */
export function unitsOf(draft) {
  const { phrases, singles } = divide(draft)
  return [...phrases, ...singles.filter(([id]) => !isFragment(draft.source[id].text))].filter(ids => !ids.some(id => LONE_MERIDIEM.test(draft.source[id].text.trim()))).map(ids => {
    const texts = ids.map(id => [draft.source[id].text, Boolean(draft.source[id].stacked)])
    const whole = texts.map(([text]) => text).join(' ').toLowerCase()
    const senses = SENSES.filter(en => whole.includes(en.toLowerCase())).map(en => draft.brief?.senses?.[en] ?? '')
    const meaning = ids.length === 1 ? draft.brief?.meanings?.[ids[0]] ?? '' : ''
    return { ids, key: JSON.stringify([draft.categoryKey, texts, senses, meaning]) }
  })
}

/**
 * Remembers wording that was checked, so the same text on another poster of the category costs no request.
 * loadCategory(categoryKey): the saved drafts of a category.
 */
export function createMemory({ loadCategory }) {
  const known = new Map()
  const categories = new Map()

  function learn(draft) {
    for (const { ids, key } of unitsOf(draft)) {
      const found = {}
      let named = false
      for (const [language, entry] of Object.entries(draft.languages)) {
        const layers = ids.map(id => entry.layers[id])
        if (layers.some(layer => !layer)) continue
        named ||= layers.some(layer => hasSampleName(layer.text, language))
        const phrase = ids.length > 1 ? readPhrases(draft, language).find(item => item.layers.join() === ids.join()) : null
        const good = layers.every(layer => layer.edited || (layer.review?.ok === true && layer.prompt >= OLDEST_PROMPT))
          && (!phrase || phrase.edited || phrase.review?.ok === true)
          && !entry.issues.some(issue => ids.includes(issue.layer) && needsRetry(issue))
        if (!good) continue
        found[language] = {
          from: draft.zip, edited: layers.some(layer => layer.edited),
          layers: layers.map((layer, index) => ({ text: draft.source[ids[index]].stacked ? unstack(layer.text) : layer.text, model: layer.model, prompt: layer.prompt })),
        }
      }
      // Sample names are dealt out per poster, so they would no longer match the other texts.
      if (named) continue
      const saved = known.get(key) ?? known.set(key, {}).get(key)
      for (const [language, item] of Object.entries(found)) if (!saved[language] || (item.edited && !saved[language].edited)) saved[language] = item
    }
  }

  /** Reads the saved drafts of a category once. */
  function prime(categoryKey) {
    if (!categories.has(categoryKey)) categories.set(categoryKey, loadCategory(categoryKey).then(drafts => drafts.forEach(learn)))
    return categories.get(categoryKey)
  }

  /** Fills in what is known and returns the targets that are left, with the number of texts taken over. */
  function fill({ context, draft, targets, now = () => new Date().toISOString() }) {
    const layers = new Map(context.layers.map(layer => [layer.id, layer]))
    const units = unitsOf(draft).filter(unit => known.has(unit.key))
    const left = {}
    let reused = 0
    for (const [language, wanted] of Object.entries(targets)) {
      const allowed = new Set(layersFor(context, language).map(layer => layer.id))
      const done = new Set()
      for (const { ids, key } of units) {
        const item = known.get(key)[language]
        const saved = draft.languages[language]?.layers
        if (!item || ids.some(id => !wanted.includes(id) || !allowed.has(id) || saved?.[id])) continue
        const checked = ids.map((id, index) => verifyLayer(layers.get(id), language, item.layers[index].text))
        if (checked.some(({ text, issues }) => text === null || issues.some(needsRetry))) continue
        const entry = draft.languages[language] ??= { layers: {}, issues: [], fontChanges: [] }
        delete entry.checked
        ids.forEach((id, index) => {
          const { model, prompt } = item.layers[index]
          entry.issues = [...entry.issues.filter(issue => issue.layer !== id), ...checked[index].issues]
          entry.layers[id] = { text: checked[index].text, model, prompt, at: now(), reused: item.from }
          done.add(id)
        })
      }
      if (done.size) copyToEchoes(draft, language)
      reused += done.size
      const rest = wanted.filter(id => !done.has(id))
      if (rest.length) left[language] = rest
      else if (done.size) delete draft.failures[language]
    }
    return { left, reused }
  }

  return { prime, learn, fill }
}
