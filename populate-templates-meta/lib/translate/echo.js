/** A copy of a text laid almost on top of it as its shadow. Both must always hold the same words. */
const MOST_SHIFT = 0.35
const MOST_GROWTH = 0.05
const MOST_TURN = 3

const wordsOf = layer => layer.text.replace(/\s+/g, ' ').trim()

function covers(first, second) {
  const [a, b] = [first.look, second.look]
  if (!(a?.x != null && b?.x != null) || wordsOf(first) !== wordsOf(second)) return false
  return Math.abs(a.size - b.size) <= a.size * MOST_GROWTH && Math.abs(a.angle - b.angle) <= MOST_TURN
    && Math.hypot(a.x - b.x, a.y - b.y) <= a.size * MOST_SHIFT
}

/** Returns { <shadow id>: <id of the text it copies> }. */
export function findEchoes(layers) {
  const echoes = {}
  layers.forEach((layer, index) => {
    const first = layers.slice(0, index).find(other => !echoes[other.id] && covers(other, layer))
    if (first) echoes[layer.id] = first.id
  })
  return echoes
}

export function echoOf(draft, id) {
  const first = draft.source[id]?.echoOf
  return first && [id, first].every(item => draft.source[item]?.action === 'translate') ? first : null
}

export function echoInContext(context, id) {
  const find = item => context.layers.find(layer => layer.id === item)
  const first = find(id)?.echoOf
  return first && [id, first].every(item => find(item)?.translate) ? first : null
}

/** Replaces shadows by the text they copy. */
export const withoutEchoes = (ids, firstOf) => [...new Set(ids.map(id => firstOf(id) ?? id))]

const pairsOf = draft => Object.keys(draft.source).map(id => [echoOf(draft, id), id]).filter(([first]) => first)

function put(entry, from, to) {
  if (entry.layers[from]) entry.layers[to] = structuredClone(entry.layers[from])
  else delete entry.layers[to]
}

export function copyToEchoes(draft, language) {
  const entry = draft.languages[language]
  if (!entry) return
  for (const [first, echo] of pairsOf(draft)) {
    put(entry, first, echo)
    entry.issues = entry.issues.filter(issue => issue.layer !== echo)
  }
}

const inOnePhrase = (draft, ids) => (draft.brief?.phrases ?? []).some(({ layers }) => ids.every(id => layers.includes(id)))

/** Texts whose shadow says something else, because the phrase was once divided over both. Only a new translation helps. */
export function tornEchoes(draft, language) {
  const layers = draft.languages[language]?.layers ?? {}
  return pairsOf(draft).filter(([first, echo]) => layers[first] && layers[echo] && layers[first].text !== layers[echo].text).map(([first]) => first)
}

/** Makes shadows of older drafts equal wherever it is clear which of the two texts is right. */
export function mendEchoes(draft, language) {
  const entry = draft.languages[language]
  for (const [first, echo] of pairsOf(draft)) {
    const [a, b] = [entry.layers[first], entry.layers[echo]]
    if (!a && !b) continue
    const joined = id => (draft.brief?.phrases ?? []).some(({ layers }) => layers.includes(id))
    if (a && b && a.text !== b.text && !a.edited && !b.edited && inOnePhrase(draft, [first, echo])) continue
    const echoIsRight = !a || (b && !a.edited && (b.edited || (joined(echo) && !joined(first))))
    if (echoIsRight) put(entry, echo, first)
    else put(entry, first, echo)
  }
}
