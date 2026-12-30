import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { QuotaExhaustedError } from '../lib/gemini.js'
import names from '../lib/translate/data/names.json' with { type: 'json' }
import { isFragment } from '../lib/translate/memory.js'
import { modelsOf } from '../lib/translate/models.js'
import { templateData } from '../lib/translate/report/build.js'
import { planJobs, plannedRequests, runPlans } from '../lib/translate/run.js'
import { createStore } from '../lib/translate/store.js'

const LATIN = ['vi', 'de', 'fr']
const publishedElsewhere = ids => async () => Object.fromEntries(Object.keys(names.languages).filter(code => !LATIN.includes(code)).map(code => [code, Object.fromEntries(ids.map(id => [id, { text: 'x' }]))]))
const ALL_IDS = Array.from({ length: 9 }, (_, index) => `Text_${index}`)

async function withStore(action) {
  const directory = await mkdtemp(join(tmpdir(), 'share-'))
  try {
    await action(createStore(directory))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** posters: { <zip>: [texts] }. Only three languages are open, the others count as published. */
async function plansFor(store, posters, { category = 'Sale', ...options } = {}) {
  const published = await publishedElsewhere(ALL_IDS)()
  return planJobs({
    jobs: Object.keys(posters).map(zip => ({ categoryKey: category, category, zip })), store, publishedOf: () => published,
    load: async ({ zip }) => ({ layers: posters[zip].map((text, index) => ({ id: `Text_${index}`, fontName: 'BEBAS.ttf', text })), preview: null }), ...options,
  })
}

function fakeGemini({ word = text => `${text.toLowerCase()} abc`, phrases = () => [], doubt = () => false, fail = () => null, skip = () => false } = {}) {
  const calls = []
  const factory = ({ models: [model] }) => ({
    stats: () => ({ requests: 0, promptTokens: 0, outputTokens: 0, thoughtsTokens: 0 }),
    async generateJson({ parts }) {
      const bodies = parts.map(part => part.text).filter(text => text?.startsWith('{')).map(text => JSON.parse(text))
      if (bodies[0].judge) return { json: { decor: {}, phrases: phrases(bodies[0]) }, model }
      const review = Object.values(bodies[0].languages)[0].translations
      const call = { model, review: Boolean(review), bodies, correction: parts.at(-1).text.startsWith('Your previous') }
      calls.push(call)
      const error = fail(call, calls)
      if (error) throw error
      const answers = bodies.map(body => Object.fromEntries(Object.entries(body.languages).map(([language, rules]) => [language, Object.fromEntries(review
        ? [...Object.keys(rules.translations), ...Object.keys(rules.phrases ?? {})].map(id => [id, { back: 'x', ok: !doubt(language, id, rules), issue: '' }])
        : rules.layers.map(id => [id, word(body.layers.find(layer => layer.id === id).text, language, model)]))])))
      if (bodies.length === 1) return { json: answers[0], model }
      return { json: Object.fromEntries(bodies.map((body, index) => [body.poster, answers[index]]).filter(([name]) => !skip(name, call))), model }
    },
  })
  return { calls, factory, translations: () => calls.filter(call => !call.review) }
}

const run = (store, plans, gemini, models = ['A', 'B']) => runPlans({
  plans, store, config: { apiKey: 'k', rpm: 5, models, reviewModels: ['R'] }, geminiFactory: gemini.factory, log: () => {},
})

test('a checked text is taken over on another poster of the category and checked again there', () => withStore(async store => {
  await run(store, await plansFor(store, { 'a.zip': ['SHOP NOW'] }), fakeGemini())
  const gemini = fakeGemini()
  const { drafts: [draft], reusedTexts } = await run(store, await plansFor(store, { 'b.zip': ['SHOP NOW'] }), gemini)
  assert.deepEqual([gemini.translations().length, gemini.calls.length, reusedTexts], [0, 1, 3])
  const { text, reused, model, review } = draft.languages.vi.layers.Text_0
  assert.deepEqual([text, reused, model, review.ok], ['shop now abc', 'a.zip', 'A', true])
  assert.deepEqual(modelsOf(draft.languages.vi), [])
  assert.equal(templateData(draft, { image: '', fontFiles: {} }).languages.vi.rows[0].reused, 'a.zip')

  const other = fakeGemini()
  await run(store, await plansFor(store, { 'c.zip': ['SHOP NOW'] }, { category: 'Party' }), other)
  assert.equal(other.translations().length, 1)
  const capitals = fakeGemini()
  await run(store, await plansFor(store, { 'd.zip': ['Shop now'] }), capitals)
  assert.equal(capitals.translations().length, 1)
}))

test('the rest of the poster is translated with the taken over text in view, by any model', () => withStore(async store => {
  await run(store, await plansFor(store, { 'a.zip': ['SHOP NOW'] }), fakeGemini())
  const gemini = fakeGemini()
  const { drafts: [draft] } = await run(store, await plansFor(store, { 'b.zip': ['SHOP NOW', 'Big gifts'] }), gemini, ['B'])
  const [call] = gemini.translations()
  assert.equal(gemini.translations().length, 1)
  assert.deepEqual([call.bodies[0].languages.vi.layers, call.bodies[0].languages.vi.done], [['Text_1'], { Text_0: 'shop now abc' }])
  assert.deepEqual([draft.languages.vi.layers.Text_0.model, modelsOf(draft.languages.vi)], ['A', ['B']])
}))

test('text that is doubted, holds a sample name or is redone is not taken over', () => withStore(async store => {
  await run(store, await plansFor(store, { 'a.zip': ['SHOP NOW'] }), fakeGemini({ doubt: language => language === 'vi' }))
  const doubted = fakeGemini()
  await run(store, await plansFor(store, { 'b.zip': ['SHOP NOW'] }), doubted)
  assert.deepEqual(Object.keys(doubted.translations()[0].bodies[0].languages), ['vi'])

  const named = { word: (text, language) => (text === 'JOHN' ? names.languages[language].male[0] : 'abc') }
  await run(store, await plansFor(store, { 'c.zip': ['JOHN'] }), fakeGemini(named))
  const again = fakeGemini(named)
  await run(store, await plansFor(store, { 'd.zip': ['JOHN'] }), again)
  assert.equal(again.translations().length, 1)

  const redo = fakeGemini()
  await run(store, await plansFor(store, { 'a.zip': ['SHOP NOW'] }, { redo: true }), redo)
  assert.ok(redo.translations().length > 0)
  assert.equal((await store.load('Sale', 'a_zip')).languages.vi.layers.Text_0.reused, undefined)
}))

test('a phrase is only taken over as a whole', () => withStore(async store => {
  const phrases = ({ layers }) => (layers.length > 1 ? [{ layers: ['Text_0', 'Text_1'], meaning: 'sale day' }] : [])
  await run(store, await plansFor(store, { 'a.zip': ['BLACK', 'FRIDAY'] }), fakeGemini({ phrases }))
  const same = fakeGemini({ phrases })
  await run(store, await plansFor(store, { 'b.zip': ['BLACK', 'FRIDAY'] }), same)
  assert.equal(same.translations().length, 0)
  const part = fakeGemini({ phrases })
  await run(store, await plansFor(store, { 'c.zip': ['BLACK', 'SHOES'] }), part)
  assert.deepEqual(part.translations()[0].bodies[0].languages.vi.layers, ['Text_0', 'Text_1'])
}))

const THREE = { 'a.zip': ['One coat'], 'b.zip': ['Two hats'], 'c.zip': ['Red shoes'] }

test('small posters of a category share a request and get their own texts back', () => withStore(async store => {
  const gemini = fakeGemini()
  const plans = await plansFor(store, THREE)
  assert.equal(plannedRequests(plans).length, 1)
  const { drafts } = await run(store, plans, gemini)
  assert.deepEqual(gemini.translations().map(call => call.bodies.map(body => body.poster)), [['P1', 'P2', 'P3']])
  assert.deepEqual(drafts.map(draft => draft.languages.de.layers.Text_0.text), ['one coat abc', 'two hats abc', 'red shoes abc'])
  assert.equal(gemini.calls.filter(call => call.review).length, 3)

  const long = 'word '.repeat(400).trim()
  assert.equal(plannedRequests(await plansFor(store, { 'x.zip': [`${long} x`], 'y.zip': [`${long} y`], 'z.zip': [`${long} z`], 'w.zip': [`${long} w`] })).length, 4)
}))

test('a poster left out of a shared answer is asked again, a refused one does not stop the others', () => withStore(async store => {
  const missing = fakeGemini({ skip: (name, call) => name === 'P2' && !call.correction })
  const first = await run(store, await plansFor(store, THREE), missing)
  assert.deepEqual(missing.translations().map(call => [call.bodies.length, call.correction]), [[3, false], [1, true]])
  assert.equal(first.drafts[1].languages.vi.layers.Text_0.text, 'two hats abc')

  const refused = fakeGemini({ fail: call => (!call.review && call.bodies.some(body => body.layers[0].text === 'Two hats') ? new Error('refused') : null) })
  const { drafts } = await run(store, await plansFor(store, { 'd.zip': ['One coat'], 'e.zip': ['Two hats'], 'f.zip': ['Red shoes'] }, { category: 'Party' }), refused)
  assert.deepEqual(drafts.map(draft => Object.keys(draft.failures).length), [0, 3, 0])
}))

test('the next model takes over a shared request when the first has no quota', () => withStore(async store => {
  const gemini = fakeGemini({ fail: call => (call.model === 'A' ? new QuotaExhaustedError(['A']) : null) })
  const { drafts, waiting } = await run(store, await plansFor(store, THREE), gemini)
  assert.deepEqual([waiting, drafts.map(draft => modelsOf(draft.languages.vi)[0])], [[], ['B', 'B', 'B']])
  const none = await run(store, await plansFor(store, { 'd.zip': ['Blue ties'], 'e.zip': ['Old bags'] }), gemini, ['A'])
  assert.equal(none.waiting.length, 2)
}))

test('a word that depends on its neighbours is translated on every poster', () => withStore(async store => {
  for (const text of ['OFF', 'UP TO', 'Extra off', 'SALE', 'BUY 1', '1 FREE', 'WELCOME TO', 'of the year', '& friends', 'H A P P Y']) assert.equal(isFragment(text), true, text)
  for (const text of ['SHOP NOW', '50% OFF', 'UP TO 50% OFF', 'For All Merchandise', 'LIMITED TIME ONLY', 'DISCOUNT UP TO 50%', 'BUY NOW!!!', '123 Washington DC,\nNew York']) assert.equal(isFragment(text), false, text)

  await run(store, await plansFor(store, { 'a.zip': ['OFF', 'SHOP NOW'] }), fakeGemini({ word: () => 'abc' }))
  const gemini = fakeGemini({ word: () => 'xyz' })
  const { drafts: [draft] } = await run(store, await plansFor(store, { 'b.zip': ['OFF', 'SHOP NOW'] }), gemini)
  assert.deepEqual(gemini.translations()[0].bodies[0].languages.vi.layers, ['Text_0'])

  draft.languages.vi.layers.Text_0.reused = 'a.zip'
  draft.languages.de.layers.Text_0 = { ...draft.languages.de.layers.Text_0, reused: 'a.zip', edited: true }
  await store.save(draft)
  const [plan] = await plansFor(store, { 'b.zip': ['OFF', 'SHOP NOW'] })
  assert.deepEqual(plan.targets, { vi: ['Text_0'] })
  const { drafts: [fixed] } = await run(store, [plan], fakeGemini({ word: () => 'mno' }))
  const { Text_0, Text_1 } = fixed.languages.vi.layers
  assert.deepEqual([Text_0.text, Text_0.reused, Text_1.text, Text_1.reused], ['mno', undefined, 'abc', 'a.zip'])
}))
