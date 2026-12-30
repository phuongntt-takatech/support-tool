import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { hashText, layersFor } from './context.js'
import { echoInContext, mendEchoes, tornEchoes } from './echo.js'
import { LANGUAGE_CODES } from './languages.js'
import { doubtedPhrases, readPhrases } from './brief.js'
import { wronglyReused } from './memory.js'
import { needsRetry, unstack, verifyLayer } from './verify.js'

export const DRAFT_VERSION = 1

export function createStore(directory) {
  const fileOf = (categoryKey, zipKey) => join(directory, categoryKey, `${zipKey}.json`)

  async function load(categoryKey, zipKey) {
    try {
      const draft = JSON.parse(await readFile(fileOf(categoryKey, zipKey), 'utf8'))
      if (draft.version !== DRAFT_VERSION) throw new Error(`Unsupported draft version in ${fileOf(categoryKey, zipKey)}`)
      return draft
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }

  let queue = Promise.resolve()

  function save(draft) {
    queue = queue.catch(() => {}).then(() => write(draft))
    return queue
  }

  async function write(draft) {
    const file = fileOf(draft.categoryKey, draft.zipKey)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(`${file}.tmp`, JSON.stringify(draft, null, 2))
    await rename(`${file}.tmp`, file)
  }

  async function loadAll() {
    let folders
    try {
      folders = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    const drafts = []
    for (const folder of folders.filter(entry => entry.isDirectory())) drafts.push(...await loadCategory(folder.name))
    return drafts
  }

  async function loadCategory(categoryKey) {
    let files
    try {
      files = await readdir(join(directory, categoryKey))
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    const drafts = []
    for (const name of files.filter(file => file.endsWith('.json')).sort()) drafts.push(await load(categoryKey, name.slice(0, -5)))
    return drafts
  }

  return { load, save, loadAll, loadCategory }
}

function describeSource(layer) {
  return {
    text: layer.text,
    fontName: layer.fontName,
    action: layer.action,
    reason: layer.reason,
    lines: layer.lines,
    stacked: Boolean(layer.stacked),
    echoOf: layer.echoOf ?? null,
    hash: hashText(layer.text),
  }
}

/** Drafts saved by an older version do not say how the source is laid out. */
export const hasLayout = draft => Object.values(draft.source).every(source => 'stacked' in source && 'echoOf' in source)

export function addLayout(draft, context) {
  for (const layer of context.layers) {
    const source = draft.source[layer.id]
    if (source?.hash === hashText(layer.text)) Object.assign(source, { action: layer.action, reason: layer.reason, lines: layer.lines, stacked: Boolean(layer.stacked), echoOf: layer.echoOf ?? null })
  }
}

export const hasEdits = draft => Object.values(draft.languages).some(entry => Object.values(entry.layers).some(layer => layer.edited))

export function newDraft({ categoryKey, zipKey, context }) {
  return {
    version: DRAFT_VERSION,
    categoryKey,
    zipKey,
    category: context.category,
    zip: context.zip,
    sensitive: context.sensitive,
    source: Object.fromEntries(context.layers.map(layer => [layer.id, describeSource(layer)])),
    languages: {},
    failures: {},
  }
}

/** Checks saved translations again, so drafts follow the current rules. */
export function recheck(draft, context) {
  for (const [language, entry] of Object.entries(draft.languages)) {
    mendEchoes(draft, language)
    for (const layer of context.layers.filter(item => item.translate && entry.layers[item.id])) {
      if (echoInContext(context, layer.id)) {
        entry.issues = entry.issues.filter(issue => issue.layer !== layer.id)
        continue
      }
      const saved = entry.layers[layer.id].text
      const { issues } = verifyLayer(layer, language, layer.stacked ? unstack(saved) : saved)
      entry.issues = [...entry.issues.filter(issue => issue.layer !== layer.id), ...issues]
    }
    for (const id of tornEchoes(draft, language)) entry.issues.push({ layer: id, level: 'error', code: 'echo', detail: '' })
  }
}

/** Decides what one template still needs. published: { <language>: { <layer id>: ... } } from Firebase. */
export function planTemplate({ context, draft, published = {}, redo = false, retryFailed = false, retryMissing = false, discardEdits = false }) {
  const changed = redo ? [] : context.layers
    .filter(layer => draft?.source[layer.id] && draft.source[layer.id].hash !== hashText(layer.text))
    .map(layer => layer.id)
  const targets = {}
  const failed = []
  if (!context.layers.some(layer => layer.translate)) return { status: 'no-text', targets, changed, failed }
  if (changed.length) return { status: 'changed', targets, changed, failed }

  if (redo && !discardEdits && draft && hasEdits(draft)) return { status: 'edited', targets, changed, failed }

  for (const language of LANGUAGE_CODES) {
    const saved = draft?.languages[language]
    const broken = new Set((saved?.issues ?? []).filter(needsRetry).map(issue => issue.layer)
      .filter(id => !saved.layers[id]?.edited))
    if (saved && retryFailed) for (const { layers, edited } of doubtedPhrases(draft, language)) if (!edited) layers.forEach(id => broken.add(id))
    const torn = saved ? tornEchoes(draft, language) : []
    const together = torn.flatMap(id => readPhrases(draft, language).find(phrase => phrase.layers.includes(id))?.layers ?? [id]).filter(id => !saved.layers[id].edited)
    const again = saved ? [...wronglyReused(draft, language), ...together] : []
    const missing = layersFor(context, language).map(layer => layer.id).filter(id => {
      if (echoInContext(context, id)) return false
      if (redo || again.includes(id)) return true
      if (broken.has(id)) return retryFailed || (retryMissing && !saved.layers[id])
      return !saved?.layers[id] && !published[language]?.[id]
    })
    if (!missing.length) continue
    if (draft?.failures[language] && !retryFailed && !retryMissing && !redo) failed.push(language)
    else targets[language] = missing
  }
  const status = Object.keys(targets).length ? 'translate' : failed.length ? 'failed' : 'done'
  return { status, targets, changed, failed }
}
