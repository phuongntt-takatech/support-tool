import test from 'node:test'
import assert from 'node:assert/strict'
import { readPhrases } from '../lib/translate/brief.js'
import { classifyLayers } from '../lib/translate/classify.js'
import { buildContext } from '../lib/translate/context.js'
import { applyCorrections } from '../lib/translate/corrections.js'
import { applyDecor } from '../lib/translate/decor.js'
import { copyToEchoes, findEchoes } from '../lib/translate/echo.js'
import { loadFontSupport } from '../lib/translate/fonts.js'
import { translateRequest } from '../lib/translate/prompt.js'
import { planPublish } from '../lib/translate/publish.js'
import { newDraft, planTemplate, recheck } from '../lib/translate/store.js'
import { briefHash } from '../lib/translate/brief.js'
import { pendingReview, translatePosters } from '../lib/translate/translate.js'
import { verifyLayer } from '../lib/translate/verify.js'

const fonts = await loadFontSupport()
const at = (x, y, size = 100, angle = 0) => ({ x, y, size, angle, left: 0, top: 0, opacity: 1 })
const POSTER = [['E - SPORT', at(100, 0)], ['GAME', at(100, 200)], ['BATTLES', at(100, 400)], ['GAME', at(90, 195)]]
const contextOf = (items = POSTER) => buildContext({
  category: 'Event', zip: 'a.zip', layers: classifyLayers(items.map(([text, look], index) => ({ id: `Text_${index}`, fontName: 'BEBAS.ttf', text, look }))),
})
const ALL = ['Text_0', 'Text_1', 'Text_2', 'Text_3']

function poster(texts, phrases = [{ layers: ALL, meaning: 'title' }], items = POSTER) {
  const context = contextOf(items)
  const draft = newDraft({ categoryKey: 'Event', zipKey: 'a_zip', context })
  draft.brief = { hash: briefHash(context), phrases, meanings: {}, senses: {}, addresses: {} }
  if (texts) draft.languages.vi = { issues: [], fontChanges: [], layers: Object.fromEntries(texts.map((text, index) => [`Text_${index}`, { text, model: 'M', prompt: 6 }])) }
  applyDecor(context, draft)
  recheck(draft, context)
  return { context, draft }
}
const textsOf = draft => ALL.map(id => draft.languages.vi.layers[id]?.text)

test('only a copy laid on the text itself is its shadow', () => {
  const pair = (look, text = 'GAME') => findEchoes([{ id: 'a', text: 'GAME', look: at(100, 200) }, { id: 'b', text, look }])
  assert.deepEqual(pair(at(90, 195)), { b: 'a' })
  assert.deepEqual(pair(at(90, 260)), {})
  assert.deepEqual(pair(at(90, 195, 120)), {})
  assert.deepEqual(pair(at(90, 195, 100, 90)), {})
  assert.deepEqual(pair(at(90, 195), 'GAMES'), {})
  assert.deepEqual(findEchoes([{ id: 'a', text: 'GAME' }, { id: 'b', text: 'GAME' }]), {})
})

test('a phrase is not divided over a text and its shadow', () => {
  const { context, draft } = poster(['THỂ THAO', 'ĐIỆN TỬ', 'TRANH TÀI', 'ĐIỆN TỬ'])
  assert.deepEqual(context.phrases[0].layers, ['Text_0', 'Text_1', 'Text_2'])
  assert.equal(readPhrases(draft, 'vi')[0].text, 'THỂ THAO ĐIỆN TỬ TRANH TÀI')
  assert.equal(translateRequest({ context, preview: null, targets: { vi: ['Text_0', 'Text_1', 'Text_2'] }, textOf: () => null }).parts[0].text.includes('Text_3'), false)
  assert.equal(pendingReview(draft).vi.includes('Text_3'), false)
})

test('a phrase already divided over both is blocked and translated again as a whole', () => {
  const { context, draft } = poster(['TRẬN ĐẤU', 'TRÒ CHƠI', 'THỂ THAO', 'ĐIỆN TỬ'])
  assert.deepEqual(draft.languages.vi.issues.filter(issue => issue.code === 'echo').map(issue => issue.layer), ['Text_1'])
  recheck(draft, context)
  assert.equal(draft.languages.vi.issues.filter(issue => issue.code === 'echo').length, 1)
  assert.deepEqual(planTemplate({ context, draft, retryMissing: true }).targets.vi, ['Text_0', 'Text_1', 'Text_2'])
  const plan = planPublish({ context: contextOf(), draft, fonts, published: {} })
  assert.ok(plan.blocked.some(({ language }) => language === 'vi'))
})

test('the new translation is copied to the shadow and may be published', async () => {
  const { context, draft } = poster(['TRẬN ĐẤU', 'TRÒ CHƠI', 'THỂ THAO', 'ĐIỆN TỬ'])
  const json = { vi: { Text_0: 'THỂ THAO', Text_1: 'ĐIỆN TỬ', Text_2: 'TRANH TÀI' } }
  await translatePosters({
    posters: [{ context, preview: null, draft, targets: { vi: ['Text_0', 'Text_1', 'Text_2'] } }],
    gemini: { generateJson: async () => ({ json, model: 'M' }) }, fonts, save: async () => {},
  })
  assert.deepEqual(textsOf(draft), ['THỂ THAO', 'ĐIỆN TỬ', 'TRANH TÀI', 'ĐIỆN TỬ'])
  assert.equal(draft.languages.vi.issues.some(issue => issue.level === 'error'), false)
  assert.equal(planTemplate({ context, draft }).targets.vi, undefined)
  assert.equal(planPublish({ context: contextOf(), draft, fonts, published: {} }).add['vi/Event/a_zip'].Text_3.text, 'ĐIỆN TỬ')
})

test('texts that were translated apart follow the one inside the phrase', () => {
  const { draft } = poster(['A', 'TRÒ CHƠI', 'B', 'GAME ONLINE'], [{ layers: ['Text_2', 'Text_3'], meaning: '' }])
  assert.deepEqual(textsOf(draft), ['A', 'GAME ONLINE', 'B', 'GAME ONLINE'])
})

test('a correction of the text reaches its shadow, the shadow alone cannot be corrected', () => {
  const { context, draft } = poster(['A', 'GAME', 'B', 'GAME'])
  const edit = (id, text) => applyCorrections({ context, draft, fonts, edits: { vi: { [id]: { base: 'GAME', text } } } })
  assert.equal(edit('Text_3', 'KHÁC').rejected.length, 1)
  assert.equal(edit('Text_1', 'TRÒ CHƠI').applied, 1)
  assert.deepEqual(textsOf(draft), ['A', 'TRÒ CHƠI', 'B', 'TRÒ CHƠI'])
  copyToEchoes(draft, 'vi')
  assert.equal(draft.languages.vi.layers.Text_3.edited, draft.languages.vi.layers.Text_1.edited)
})

test('Greek keeps E-SPORT and GAMING, other English words stay blocked', () => {
  const layer = contextOf([['BATTLES', at(0, 0)]]).layers[0]
  const errors = (language, text) => verifyLayer(layer, language, text).issues.filter(issue => issue.level === 'error').map(issue => issue.code)
  assert.deepEqual([errors('el', 'E-SPORT'), errors('el', 'GAMING'), errors('el', 'BATTLES'), errors('bg', 'GAMING')], [[], [], ['script'], ['script']])
})
