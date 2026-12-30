import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyLayers } from '../lib/translate/classify.js'
import { buildContext, layersFor } from '../lib/translate/context.js'
import { applyCorrections } from '../lib/translate/corrections.js'
import { chooseDecor, readPoster, needsAI, surelyContent, undecided } from '../lib/translate/decor.js'
import { loadFontSupport } from '../lib/translate/fonts.js'
import { readRequest } from '../lib/translate/prompt.js'
import { templateData } from '../lib/translate/report/build.js'
import { newDraft } from '../lib/translate/store.js'
import { textLayers } from '../lib/translate/template.js'

const fonts = await loadFontSupport()
const contextOf = (texts, looks = []) => buildContext({
  category: 'Party', zip: 'a.zip', layers: classifyLayers(texts.map((text, index) => ({ id: `Text_${index}`, fontName: 'BEBAS.ttf', text, ...(looks[index] ? { look: looks[index] } : {}) }))),
})
const start = (...args) => { const context = contextOf(...args); return { context, draft: newDraft({ categoryKey: 'Party', zipKey: 'a_zip', context }) } }
const decoration = (...ids) => Object.fromEntries(ids.map(id => [id, { role: 'decoration', reason: 'Hoạ tiết' }]))
const decide = (item, json) => readPoster({ ...item, poster: null, fonts, save: async () => {}, gemini: { generateJson: async () => ({ json: json && { decor: json }, model: 'R' }) } })
const translated = item => layersFor(item.context, 'vi').map(layer => layer.id)

test('size, position, angle and opacity are read from the template', () => {
  const layer = { type: 'Text', name: 'Text_1', text: 'Party', textSize: 50, textAlpha: 51, matrix: [0, -2, 144, 2, 0, 960, 0, 0, 1] }
  const [{ look }] = textLayers({ layers: [layer], posterAtDesignInfo: { editorWidth: 1440, editorHeight: 1920 } })
  assert.deepEqual(look, { size: 100, x: 144, y: 960, left: 0.1, top: 0.5, angle: 90, opacity: 0.2 })
})

test('text that always informs is never offered as decoration', () => {
  const looks = [{ size: 100, opacity: 1 }, { size: 300, opacity: 0.1 }, ...Array(4).fill({ size: 10, opacity: 1 })]
  const context = contextOf(['Sale', 'Sale Sale', '7 PM', 'Call 0123456789', 'One two three four five six seven eight nine', 'Party'], looks)
  assert.deepEqual([...surelyContent(context)], ['Text_0', 'Text_2', 'Text_3', 'Text_4'])
  assert.equal(needsAI(contextOf(['Great party']), {}), false)
})

test('AI sees every layer and judges only the open ones', async () => {
  const item = start(['Happy New Year', 'P\na\nr\nt\ny', '7 PM'], [{ size: 200, left: 0.2, top: 0.2, angle: 0, opacity: 1 }, { size: 50, left: 0, top: 0.1, angle: 0, opacity: 0.5 }])
  const body = JSON.parse(readRequest({ context: item.context, poster: null, judge: ["Text_1"] }).parts[0].text)
  assert.deepEqual(body.judge, ['Text_1'])
  assert.deepEqual(body.layers[1], { id: 'Text_1', text: 'Party', size: 25, left: 0, top: 10, opacity: 50 })
  assert.equal(body.layers.length, 3)
  await decide(item, decoration('Text_0', 'Text_1', 'Text_2'))
  assert.deepEqual(translated(item), ['Text_0', 'Text_2'])
  assert.deepEqual([item.draft.decor.Text_0.by, item.draft.decor.Text_1.by, undecided(item.context, item.draft)], ['code', 'ai', []])
})

test('unclear answers count as content, a broken answer is an error', async () => {
  const item = start(['Happy', 'Party', 'Club'])
  await decide(item, { Text_1: { role: 'maybe' } })
  assert.equal(translated(item).length, 3)
  await assert.rejects(decide(start(['Happy', 'Party']), null), /describe the poster/)
})

test('copies of a translated text are translated too', async () => {
  const item = start(['Holiday', 'HOLIDAY ', 'Party', 'party'])
  await decide(item, decoration('Text_1', 'Text_2', 'Text_3'))
  assert.deepEqual(translated(item), ['Text_0', 'Text_1'])
})

test('a person can overrule AI, and a translation set aside comes back', async () => {
  const item = start(['Happy', 'Party'])
  item.draft.languages.vi = { layers: { Text_0: { text: 'Vui' }, Text_1: { text: 'Tiệc' } }, issues: [{ layer: 'Text_1', level: 'warning', code: 'identical' }], fontChanges: [] }
  await decide(item, decoration('Text_1'))
  const { vi } = item.draft.languages
  assert.deepEqual([Object.keys(vi.layers), vi.issues, vi.fontChanges.flatMap(change => change.layers).includes('Text_1')], [['Text_0'], [], false])
  assert.deepEqual(templateData(item.draft, { image: null, fontFiles: {} }).decor.map(entry => [entry.id, entry.keep, entry.by]), [['Text_0', false, 'ai'], ['Text_1', true, 'ai']])

  const fresh = { draft: item.draft, context: contextOf(['Happy', 'Party']), fonts }
  const result = applyCorrections({ ...fresh, edits: { vi: { Text_1: { base: 'Tiệc', text: 'Bữa tiệc' } } }, decor: { Text_1: false, Text_9: true } })
  assert.deepEqual([result.decor, result.applied, result.rejected.length], [1, 1, 1])
  assert.deepEqual([vi.layers.Text_1.text, item.draft.source.Text_1.action, item.draft.decor.Text_1.by], ['Bữa tiệc', 'translate', 'person'])
})

test('a person can mark any text as decoration', () => {
  const item = start(['Happy', '7 PM'])
  assert.equal(chooseDecor({ ...item, fonts, choices: { Text_1: true } }).changed, 1)
  assert.deepEqual(translated(item), ['Text_0'])
})
