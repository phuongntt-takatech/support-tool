import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { InvalidJsonError, QuotaExhaustedError, RequestTimeoutError } from '../lib/gemini.js'
import { classifyLayers } from '../lib/translate/classify.js'
import { readTranslateConfig } from '../lib/translate/config.js'
import { buildContext, layersFor } from '../lib/translate/context.js'
import { buildWorkbook, exportRows } from '../lib/translate/export.js'
import { LANGUAGE_CODES } from '../lib/translate/languages.js'
import { translateRequest } from '../lib/translate/prompt.js'
import { createModelPool, modelsOf, translatorsOf } from '../lib/translate/models.js'
import { hasWork, isUnfinished, planJobs, runPlans, summarize } from '../lib/translate/run.js'
import { createStore } from '../lib/translate/store.js'
import { groupTargets } from '../lib/translate/translate.js'
import { stackText, verifyLayer } from '../lib/translate/verify.js'

const layersOf = texts => texts.map((text, index) => ({ id: `Text_${index}`, fontName: 'BEBAS.ttf', text }))
const contextOf = (...texts) => buildContext({ category: 'Party', zip: 'a.zip', layers: classifyLayers(layersOf(texts)) })
const check = (source, language, translation) => verifyLayer(contextOf(source).layers[0], language, translation).issues.map(issue => `${issue.level}:${issue.code}`)

test('a correct translation has no issues', () => {
  assert.deepEqual(check('Join us\ntonight', 'vi', 'Tham gia\ntối nay'), [])
  assert.deepEqual(check('Call us: +123 456 789', 'ar', 'اتصل بنا: +123 456 789'), [])
  assert.deepEqual(check('SPA', 'de', 'SPA'), [])
})

test('broken translations are blocked', () => {
  assert.deepEqual(check('Join us', 'vi', undefined), ['error:missing'])
  assert.deepEqual(check('Join us', 'vi', ' \n'), ['error:empty'])
  assert.deepEqual(check('Join us\ntonight', 'vi', 'Tham gia tối nay'), ['error:lines'])
  assert.deepEqual(check('Call us: +123 456 789', 'vi', 'Gọi: +123 456 780'), ['error:protected', 'error:numbers'])
  assert.deepEqual(check('5 gifts', 'ar', '٥ هدايا'), ['error:digits'])
  assert.deepEqual(check('Join us', 'ru', 'Join us'), ['error:script'])
  assert.deepEqual(check('Join us tonight', 'vi', 'Присоединяйтесь'), ['error:script'])
})

test('a translation too short to fill the lines may use fewer', () => {
  for (const language of ['it', 'pl', 'ja']) assert.deepEqual(check('2:00\nPM', language, '14:00'), [], language)
  assert.deepEqual(check('UP\nTO', 'pt-BR', 'ATÉ'), [])
  assert.deepEqual(check('UP\nTO', 'es', 'HASTA UN'), ['error:lines'])
  assert.deepEqual(check('SUMMER\nSALE', 'ja', '夏のセール'), ['error:lines'])
  assert.deepEqual(check('MONDAY\nTHRU\nFRIDAY\n5PM', 'hu', 'HÉTFŐTŐL\nPÉNTEKIG\n17 óra'), ['error:lines'])
  assert.deepEqual(check('Party', 'vi', 'Tiệc\nlớn'), ['error:lines'])
})

test('letter-spaced numbers may be written together', () => {
  assert.deepEqual(check('1 2 3 M A I N R O A D', 'ru', '123 МЕЙН РОУД'), [])
  assert.deepEqual(check('1 2 3 M A I N R O A D', 'ru', '1 2 3 МЕЙН РОУД'), [])
  assert.deepEqual(check('1 2 3 M A I N R O A D', 'ru', '124 МЕЙН РОУД'), ['error:numbers'])
  assert.deepEqual(check('OPEN H0USE', 'vi', 'NHÀ MẪU'), [])
  assert.deepEqual(check('H0USE', 'vi', 'NG0I NHÀ'), ['error:numbers'])
  assert.deepEqual(check('UNIT S7K 2B0', 'vi', 'CĂN HỘ S7K'), ['error:numbers'])
  assert.deepEqual(check('Room 1 2', 'ru', 'Зал 12'), ['error:numbers'])
})

test('suspicious translations get a warning', () => {
  assert.deepEqual(check('Summer Beats', 'ru', 'Летние Beats'), ['warning:latin'])
  assert.deepEqual(check('Summer Beats', 'es', 'Summer Beats'), ['warning:identical'])
  assert.deepEqual(check('12 Green Street', 'id', '12 Green Street').sort(), ['warning:english', 'warning:identical'])
  assert.deepEqual(check('Add: 16 Snowman Str', 'fr', 'Adr. : 16 Snowman Str'), ['warning:english'])
  assert.deepEqual(check('Add: 16 Snowman Str', 'de', 'Adresse: Snowman Str. 16'), [])
  assert.deepEqual(check('123A Hue Street', 'ru', 'ул. Хюэ, 123A'), [])
  assert.deepEqual(check('OFF now', 'de', 'Jetzt mit großem Rabatt'), ['warning:long'])
})

test('times are compared with the numbers of each language', () => {
  assert.deepEqual(check('Friday 8 PM', 'de', 'Freitag 20 Uhr'), [])
  assert.deepEqual(check('Friday 8 PM', 'de', 'Freitag 8 Uhr'), ['error:numbers'])
  assert.deepEqual(check('Friday 8 PM', 'am', 'ዓርብ ከምሽቱ 2 ሰዓት'), [])
  assert.deepEqual(check('Friday 8:00 PM', 'pl', 'Piątek 20:00'), [])
  assert.deepEqual(check('Friday 7:30 PM', 'vi', 'Thứ Sáu 7:30 tối'), [])
})

test('only languages that write months as numbers may add the month', () => {
  assert.deepEqual(check('December 25th', 'vi', '25 tháng 12'), [])
  assert.deepEqual(check('December 25th', 'ja', '11月25日'), ['error:numbers'])
  assert.deepEqual(check('December 25th', 'de', '25.12.'), ['error:numbers'])
  assert.deepEqual(check('2월 17일', 'de', '17. Februar'), [])
})

test('stacked text is laid out by code', () => {
  assert.equal(stackText('Tiệc', 'vi'), 'T\ni\nệ\nc')
  assert.equal(stackText('حفلة', 'ar'), 'حفلة')
  const layer = contextOf('P\na\nr\nt\ny').layers[0]
  assert.deepEqual(verifyLayer(layer, 'vi', 'Tiệc'), { text: 'T\ni\nệ\nc', issues: [] })
  assert.equal(verifyLayer(layer, 'ar', 'حفلة').issues[0].code, 'horizontal')
  assert.equal(verifyLayer(layer, 'ka', 'წვეულება').issues[0].code, 'long')
})

test('Georgian capitals are turned into the letters fonts have', () => {
  assert.equal(verifyLayer(contextOf('Party').layers[0], 'ka', 'ᲬᲕᲔᲣᲚᲔᲑᲐ').text, 'წვეულება')
})

test('the request lists kept text, protected parts and approved times', () => {
  const context = contextOf('Party', '50%', 'Call +123 456 789', '8 PM')
  const { layers, languages } = JSON.parse(translateRequest({ context, targets: { de: ['Text_0', 'Text_2', 'Text_3'] } }).parts[0].text)
  assert.deepEqual(layers[1], { id: 'Text_1', text: '50%', translate: false })
  assert.deepEqual(layers[2].protected, ['+123 456 789'])
  assert.deepEqual(languages.de.times, { Text_3: ['8 PM => 20 Uhr'] })
  assert.equal(languages.de.names.male.length, 4)
})

test('the two models must differ', () => {
  assert.deepEqual(readTranslateConfig({ GEMINI_API_KEY: 'k' }), {
    apiKey: 'k', rpm: 5, model: 'gemini-3.8-flash', reviewModel: 'gemini-3.6-flash', models: ['gemini-3.8-flash'], reviewModels: ['gemini-3.6-flash', 'gemini-3.8-flash'],
  })
  assert.throws(() => readTranslateConfig({ GEMINI_API_KEY: 'k', TRANSLATE_MODEL: 'a', TRANSLATE_REVIEW_MODEL: 'a' }), /differ/)
})

const SAMPLE = { Latin: 'abc', Cyrillic: 'где', Greek: 'αβγ', Georgian: 'აბგ', Hebrew: 'אבג', Arabic: 'ابت', Ethiopic: 'ሀለሐ', Devanagari: 'कखग', Bengali: 'কখগ', Tamil: 'கஙச', Telugu: 'కఖగ', Thai: 'กขค', Han: '汉', Hangul: '한글' }
const { LANGUAGES } = await import('../lib/translate/languages.js')
const word = language => SAMPLE[LANGUAGES[language][1]]

function fakeGemini({ fail = () => null, bad = () => false, decor = {}, phrases = [], doubt = () => false } = {}) {
  const calls = []
  const factory = ({ models }) => ({
    stats: () => ({ requests: 0, promptTokens: 0, outputTokens: 0, thoughtsTokens: 0 }),
    async generateJson({ parts }) {
      const request = JSON.parse(parts.find(part => part.text).text)
      if (request.judge) {
        calls.push({ model: models[0], judge: request.judge, languages: [] })
        const error = fail(calls.at(-1), calls)
        if (error) throw error
        return { json: { decor, phrases }, model: models[0] }
      }
      const call = { request, corrections: parts.at(-1).text, model: models[0], languages: Object.keys(request.languages), correction: parts.at(-1).text.startsWith('Your previous') }
      calls.push(call)
      const error = fail(call, calls)
      if (error) throw error
      const json = Object.fromEntries(Object.entries(request.languages).map(([language, rules]) => [language, rules.translations
        ? Object.fromEntries([...Object.keys(rules.translations), ...Object.keys(rules.phrases ?? {})].map(id => [id, doubt(language, id) ? { back: 'y', ok: false, issue: 'Thừa ý' } : { back: 'x', ok: true, issue: '' }]))
        : Object.fromEntries(rules.layers.map(id => [id, bad(language, id, call) ? '' : word(language)]))]))
      return { json, model: models[0] }
    },
  })
  return { calls, factory }
}

const LONG = 'Great party '.repeat(50).trim()
const config = { apiKey: 'k', rpm: 5, model: 'T', reviewModel: 'R' }

async function withStore(action) {
  const directory = await mkdtemp(join(tmpdir(), 'translate-'))
  try {
    await action(createStore(directory))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const plansFor = (store, texts, options = {}) => planJobs({
  jobs: [{ categoryKey: 'Party', category: 'Party', zip: 'a.zip' }],
  load: async () => ({ layers: layersOf(texts), preview: null }), store, publishedOf: () => ({}), ...options,
})
const run = (store, plans, gemini) => runPlans({ plans, config, store, geminiFactory: gemini.factory, log: () => {} })

test('a template is translated, checked and not translated again', () => withStore(async store => {
  const gemini = fakeGemini()
  const [plan] = await plansFor(store, ['Great party', '50%'])
  assert.deepEqual([plan.status, Object.keys(plan.targets).length], ['translate', 43])
  const { drafts } = await run(store, [plan], gemini)
  assert.deepEqual(gemini.calls.map(call => call.model).sort(), ['R', 'T', 'T'])
  assert.deepEqual([summarize(drafts).layers, summarize(drafts).blocked, summarize(drafts).unreviewed], [43, 0, 0])

  const saved = await store.load('Party', 'a_zip')
  assert.equal(saved.languages.vi.layers.Text_0.text, 'abc')
  assert.equal((await plansFor(store, ['Great party', '50%']))[0].status, 'done')
  const [added] = await plansFor(store, ['Great party', '50%', 'New layer'])
  assert.deepEqual(added.targets.vi, ['Text_2'])
}))

test('changed source text is reported and only redone on request', () => withStore(async store => {
  await run(store, await plansFor(store, ['Great party']), fakeGemini())
  const [changed] = await plansFor(store, ['Great dinner'])
  assert.deepEqual([changed.status, changed.changed, changed.targets, changed.review], ['changed', ['Text_0'], {}, 0])
  const [redone] = await plansFor(store, ['Great dinner'], { redo: true })
  assert.deepEqual([redone.status, redone.draft.source.Text_0.text, Object.keys(redone.targets).length], ['translate', 'Great dinner', 43])
}))

test('blocked layers are sent back once and stay blocked if still wrong', () => withStore(async store => {
  const fixed = fakeGemini({ bad: (language, id, call) => language === 'vi' && !call.correction })
  const first = await run(store, await plansFor(store, ['Great party']), fixed)
  assert.deepEqual(fixed.calls.filter(call => call.correction).map(call => call.languages), [['vi']])
  assert.equal(summarize(first.drafts).blocked, 0)

  const broken = fakeGemini({ bad: language => language === 'vi' })
  const second = await run(store, await plansFor(store, ['Great party'], { redo: true }), broken)
  assert.equal(broken.calls.filter(call => call.correction).length, 1)
  assert.equal(summarize(second.drafts).blocked, 1)
  assert.equal((await plansFor(store, ['Great party']))[0].status, 'done')
  assert.deepEqual((await plansFor(store, ['Great party'], { retryFailed: true }))[0].targets, { vi: ['Text_0'] })
}))

test('new layers sent together with corrections still get their own second try', () => withStore(async store => {
  await run(store, await plansFor(store, ['Great party']), fakeGemini({ bad: language => language === 'vi' }))
  const gemini = fakeGemini({ bad: (language, id) => language === 'vi' && id === 'Text_1' })
  await run(store, await plansFor(store, ['Great party', 'Free drinks'], { retryFailed: true }), gemini)
  assert.deepEqual(gemini.calls.filter(call => call.model === 'T').at(-1).languages, ['vi'])
}))

test('running out of quota keeps finished work and continues later', () => withStore(async store => {
  const quota = new QuotaExhaustedError(['T'])
  const limited = fakeGemini({ fail: (call, calls) => (call.model === 'T' && calls.filter(item => item.model === 'T').length > 1 ? quota : null) })
  const first = await run(store, await plansFor(store, [LONG]), limited)
  assert.deepEqual(first.stopped, ['T'])
  const [plan] = await plansFor(store, [LONG])
  assert.equal(Object.keys(plan.targets).length, 28)
  const rest = await run(store, [plan], fakeGemini())
  assert.equal(summarize(rest.drafts).layers, LANGUAGE_CODES.length)
}))

test('other failures are recorded and only retried on request', () => withStore(async store => {
  const failing = fakeGemini({ fail: call => (call.model === 'T' && call.languages.includes('vi') ? new Error('refused') : null) })
  const result = await run(store, await plansFor(store, [LONG]), failing)
  assert.equal(summarize(result.drafts).failedLanguages, 14)
  const [plan] = await plansFor(store, [LONG])
  assert.deepEqual([plan.status, plan.failed.length], ['failed', 14])
  assert.equal(Object.keys((await plansFor(store, [LONG], { retryFailed: true }))[0].targets).length, 14)
}))

test('finishing started templates fills what is missing and leaves blocked text alone', () => withStore(async store => {
  const failing = fakeGemini({ bad: (language, id) => language === 'de' && id === 'Text_0', fail: call => (call.model === 'T' && call.languages.includes('vi') ? new Error('refused') : null) })
  const { drafts: [draft] } = await run(store, await plansFor(store, [LONG]), failing)
  assert.equal(isUnfinished(draft), true)
  const [plan] = await plansFor(store, [LONG], { retryMissing: true })
  assert.deepEqual([Object.keys(plan.targets).length, 'vi' in plan.targets, 'de' in plan.targets], [15, true, true])
  const { drafts: [complete] } = await run(store, [plan], fakeGemini())
  assert.deepEqual([isUnfinished(complete), complete.failures], [false, {}])
  complete.languages.es.layers.Text_0.text = 'где'
  await store.save(complete)
  assert.deepEqual((await plansFor(store, [LONG], { retryMissing: true }))[0].targets, {})
  assert.deepEqual((await plansFor(store, [LONG], { retryFailed: true }))[0].targets, { es: ['Text_0'] })
  delete complete.languages.vi.layers.Text_0
  assert.equal(isUnfinished(complete), true)
}))

test('a finished translation is reviewed later when the reviewer had no quota', () => withStore(async store => {
  const limited = fakeGemini({ fail: call => (call.model === 'R' ? new QuotaExhaustedError(['R']) : null) })
  const first = await run(store, await plansFor(store, ['Great party']), limited)
  assert.deepEqual([first.stopped, summarize(first.drafts).unreviewed], [['R'], 43])
  const [plan] = await plansFor(store, ['Great party'])
  assert.deepEqual([plan.status, plan.review], ['done', 43])
  const later = fakeGemini()
  await run(store, [plan], later)
  assert.deepEqual([...new Set(later.calls.map(call => call.model))], ['R'])
}))

const PARTY = { Text_1: { role: 'decoration', reason: 'Trên lồng đèn' } }

test('decoration is decided once, before translating, and left out of every language', () => withStore(async store => {
  const gemini = fakeGemini({ decor: PARTY })
  const { drafts } = await run(store, await plansFor(store, ['Happy New Year', 'P\na\nr\nt\ny']), gemini)
  assert.deepEqual([gemini.calls[0].model, gemini.calls[0].judge, gemini.calls.filter(call => call.judge).length], ['R', ['Text_0', 'Text_1'], 1])
  assert.ok(Object.values(drafts[0].languages).every(entry => !entry.layers.Text_1 && entry.layers.Text_0))
  assert.deepEqual([drafts[0].source.Text_1.reason, summarize(drafts).decor, summarize(drafts).blocked], ['decoration', 1, 0])
  const [again] = await plansFor(store, ['Happy New Year', 'P\na\nr\nt\ny'])
  assert.deepEqual([again.status, again.decor], ['done', false])
}))

test('a decision made again with --redo can turn decoration into content', () => withStore(async store => {
  await run(store, await plansFor(store, ['Happy New Year', 'Party']), fakeGemini({ decor: PARTY }))
  const { drafts } = await run(store, await plansFor(store, ['Happy New Year', 'Party'], { redo: true }), fakeGemini())
  assert.equal(drafts[0].languages.vi.layers.Text_1.text, 'abc')
}))

test('nothing is translated while the decoration is unknown', () => withStore(async store => {
  for (const error of [new Error('refused'), new QuotaExhaustedError(['R'])]) {
    const gemini = fakeGemini({ fail: call => (call.judge ? error : null) })
    await run(store, await plansFor(store, ['Happy New Year', 'Party']), gemini)
    assert.equal(gemini.calls.filter(call => call.model === 'T').length, 0)
  }
  const [plan] = await plansFor(store, ['Happy New Year', 'Party'])
  assert.deepEqual([plan.asksAI, Object.keys(plan.targets).length], [true, 43])
}))

test('decoration can be decided without translating', () => withStore(async store => {
  const gemini = fakeGemini({ decor: PARTY })
  await runPlans({ plans: await plansFor(store, ['Happy New Year', 'Party']), config, store, decorOnly: true, geminiFactory: gemini.factory, log: () => {} })
  assert.equal(gemini.calls.length, 1)
  const [plan] = await plansFor(store, ['Happy New Year', 'Party'])
  assert.deepEqual([plan.decor, plan.targets.vi], [false, ['Text_0']])
}))

const WEDDING = ['The', 'WEDDING', 'Celebration', 'Free entry']
const PHRASE = [{ layers: ['Text_0', 'Text_1', 'Text_2'], meaning: 'the party for this wedding' }]

test('a phrase over several layers is translated, reviewed and sent back as a whole', () => withStore(async store => {
  const first = fakeGemini({ phrases: PHRASE, doubt: (language, id) => language === 'vi' && id.startsWith('phrase:') })
  const { drafts } = await run(store, await plansFor(store, WEDDING), first)
  const sent = first.calls.find(call => call.model === 'T').request
  assert.deepEqual([sent.phrases[0].text, sent.phrases[0].meaning], ['The WEDDING Celebration', 'the party for this wedding'])
  const reviewed = first.calls.find(call => call.model === 'R' && call.languages.includes('vi')).request
  assert.deepEqual(reviewed.languages.vi.phrases, { 'phrase:Text_0+Text_1+Text_2': 'abc abc abc' })
  assert.equal(summarize(drafts).phrases, 1)

  assert.equal((await plansFor(store, WEDDING))[0].review, 0)
  const [plan] = await plansFor(store, WEDDING, { retryFailed: true })
  assert.deepEqual(plan.targets, { vi: ['Text_0', 'Text_1', 'Text_2'] })
  const second = fakeGemini({ phrases: PHRASE })
  const result = await run(store, [plan], second)
  assert.match(second.calls.find(call => call.model === 'T').corrections, /whole phrase reads.*abc abc abc.*Thừa ý/)
  assert.equal(summarize(result.drafts).phrases, 0)
}))

test('a draft made before posters were read gets its phrases reviewed without translating again', () => withStore(async store => {
  await run(store, await plansFor(store, WEDDING), fakeGemini())
  const draft = await store.load('Party', 'a_zip')
  delete draft.brief
  await store.save(draft)
  const gemini = fakeGemini({ phrases: PHRASE })
  const { drafts } = await run(store, await plansFor(store, WEDDING), gemini)
  assert.equal(gemini.calls.some(call => call.model === 'T'), false)
  assert.ok(drafts[0].languages.vi.phrases['phrase:Text_0+Text_1+Text_2'].ok)
}))

test('the model list of the search tool is used, and the review starts at its own model', () => {
  const env = { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'best', GEMINI_FALLBACK_MODELS: 'good, gemini-3.6-flash,lite,best' }
  const { model, models, reviewModels } = readTranslateConfig(env)
  assert.deepEqual([model, models], ['gemini-3.8-flash', ['best', 'good', 'gemini-3.6-flash']])
  assert.deepEqual(reviewModels, ['lite'])
  assert.deepEqual(readTranslateConfig({ ...env, GEMINI_FALLBACK_MODELS: 'good,gemini-3.6-flash,other' }).reviewModels, ['gemini-3.6-flash', 'other', 'good', 'best'])
  assert.deepEqual(readTranslateConfig({ ...env, TRANSLATE_REVIEW_MODEL: 'good' }).reviewModels, ['good', 'lite'])
  assert.deepEqual(readTranslateConfig({ ...env, TRANSLATE_MODEL: 'lite' }).models, ['lite', 'best', 'good', 'gemini-3.6-flash'])
  assert.deepEqual(readTranslateConfig({ ...env, TRANSLATE_MODEL: 'good' }).models, ['good', 'best', 'gemini-3.6-flash'])
  assert.deepEqual(readTranslateConfig({ ...env, TRANSLATE_FALLBACK_MODELS: 'x,y' }).models, ['gemini-3.8-flash', 'x', 'y'])
  assert.deepEqual(readTranslateConfig({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-3.6-flash' }).models, ['gemini-3.8-flash', 'gemini-3.6-flash'])
})

const chain = { apiKey: 'k', rpm: 5, models: ['A', 'B', 'C'], reviewModels: ['R', 'C', 'B', 'A'] }
const runChain = (store, plans, gemini, config = chain) => runPlans({ plans, config, store, geminiFactory: gemini.factory, log: () => {} })
const quotaOf = model => new QuotaExhaustedError([model])
const modelsIn = draft => [...new Set(Object.values(draft.languages).flatMap(entry => Object.values(entry.layers)).map(layer => layer.model))]

test('the next model takes over when a model has no quota or does not exist', () => withStore(async store => {
  const gemini = fakeGemini({ fail: call => (call.model === 'A' ? quotaOf('A') : call.model === 'B' ? Object.assign(new Error('model is not found'), { status: 404 }) : null) })
  const { drafts, stopped, missing, waiting } = await runChain(store, await plansFor(store, ['Great party']), gemini)
  assert.deepEqual([modelsIn(drafts[0]), stopped, missing, waiting, drafts[0].failures], [['C'], ['A', 'B'], ['B'], [], {}])
  assert.equal(summarize(drafts).layers, 43)
  assert.ok(gemini.calls.filter(call => call.model === 'R').length)
}))

const quotaAfter = (model, count) => fakeGemini({ fail: (call, calls) => (call.model === model && calls.filter(item => item.model === model).length > count ? quotaOf(model) : null) })
const counts = draft => translatorsOf(draft).map(({ model, languages }) => [model, languages])

test('the next model finishes a half translated template at once', () => withStore(async store => {
  const gemini = quotaAfter('A', 1)
  const { drafts: [draft], waiting } = await runChain(store, await plansFor(store, [LONG, 'Join us']), gemini)
  assert.deepEqual([waiting, summarize([draft]).layers, summarize([draft]).unreviewed], [[], 86, 0])
  assert.deepEqual(modelsIn(draft).sort(), ['A', 'B'])
  assert.ok(Object.values(draft.languages).every(entry => modelsOf(entry).length === 1))
  assert.equal(new Set(gemini.calls.filter(call => call.model === 'B' && !call.request.languages.vi?.translations).flatMap(call => call.languages)).size, counts(draft).find(([model]) => model === 'B')[1])
}))

test('it stops only when no model is left, and the next run does the rest', () => withStore(async store => {
  const limited = fakeGemini({ fail: (call, calls) => (call.model !== 'R' && calls.filter(item => item.model !== 'R').length > 1 ? quotaOf(call.model) : null) })
  const first = await runChain(store, await plansFor(store, [LONG]), limited)
  const missing = 43 - Object.keys(first.drafts[0].languages).length
  assert.ok(missing > 0)
  assert.deepEqual(first.waiting.map(item => item.languages.length), [missing])
  const second = await runChain(store, await plansFor(store, [LONG]), fakeGemini())
  assert.deepEqual([summarize(second.drafts).layers, second.waiting, modelsIn(second.drafts[0])], [43, [], ['A']])
}))

test('a language that changes model is translated again as a whole, except what a person wrote', () => withStore(async store => {
  const { drafts: [draft] } = await runChain(store, await plansFor(store, ['Great party', 'Join us', 'Good food']), fakeGemini())
  delete draft.languages.vi.layers.Text_0
  Object.assign(draft.languages.vi.layers.Text_1, { text: 'Người sửa', edited: true })
  delete draft.languages.fr.layers.Text_0
  await store.save(draft)
  const free = fakeGemini()
  await runChain(store, await plansFor(store, ['Great party', 'Join us', 'Good food']), free)
  assert.deepEqual(free.calls.find(call => call.model === 'A').request.languages.vi.layers, ['Text_0'])

  delete draft.languages.vi.layers.Text_0
  await store.save(draft)
  const gemini = quotaAfter('A', 0)
  const { drafts: [after] } = await runChain(store, await plansFor(store, ['Great party', 'Join us', 'Good food']), gemini)
  assert.deepEqual(gemini.calls.find(call => call.model === 'B').request.languages.vi.layers, ['Text_0', 'Text_2'])
  assert.deepEqual([modelsOf(after.languages.vi), after.languages.vi.layers.Text_1.text, modelsOf(after.languages.de)], [['B'], 'Người sửa', ['A']])
}))

test('running out of quota while correcting does not count as waiting', () => withStore(async store => {
  const wrong = fakeGemini({ fail: call => (call.correction ? quotaOf('A') : null) })
  const english = { ...wrong, factory: options => { const client = wrong.factory(options); return { ...client, generateJson: async request => {
    const answer = await client.generateJson(request)
    if (answer.json.vi?.Text_0 === 'abc') answer.json.vi.Text_0 = 'Green Street'
    return answer
  } } } }
  const { drafts, waiting } = await runChain(store, await plansFor(store, ['Green Street']), english)
  assert.deepEqual([waiting, summarize(drafts).layers, wrong.calls.some(call => call.correction)], [[], 43, true])
}))

test('a template started by a model that was removed from the list is finished by another one', () => withStore(async store => {
  const limited = fakeGemini({ fail: (call, calls) => (call.model === 'A' && calls.filter(item => item.model === 'A').length > 1 ? quotaOf('A') : null) })
  await runChain(store, await plansFor(store, [LONG]), limited, { ...chain, models: ['A'] })
  const { drafts } = await runChain(store, await plansFor(store, [LONG]), fakeGemini(), { ...chain, models: ['B'] })
  assert.deepEqual(modelsIn(drafts[0]).sort(), ['A', 'B'])
}))

test('the review moves on too and never uses the model that translated', () => withStore(async store => {
  const gemini = fakeGemini({ fail: call => (call.model === 'R' ? quotaOf('R') : null) })
  const { drafts } = await runChain(store, await plansFor(store, ['Great party']), gemini, { ...chain, reviewModels: ['R', 'A', 'C'] })
  assert.equal(summarize(drafts).unreviewed, 0)
  assert.equal(drafts[0].languages.vi.layers.Text_0.review.model, 'C')
  const alone = fakeGemini()
  const only = await plansFor(store, ['Great party'], { redo: true })
  assert.equal(summarize((await runChain(store, only, alone, { ...chain, models: ['A'], reviewModels: ['A'] })).drafts).unreviewed, 43)
}))

test('a poster needs two requests, a long one three, and its review may take one', () => {
  const groups = (...texts) => {
    const context = contextOf(...texts)
    return groupTargets(Object.fromEntries(LANGUAGE_CODES.map(language => [language, context.layers.map(layer => layer.id)])), context).map(group => Object.keys(group).length)
  }
  assert.deepEqual(groups('Great party', 'Join us'), [22, 21])
  assert.deepEqual(groupTargets({ vi: ['Text_0'], de: ['Text_0'] }, contextOf('Great party')).length, 1)
  assert.deepEqual(groups('Great party '.repeat(30)), [22, 21])
  assert.deepEqual(groups(LONG), [15, 14, 14])
  assert.deepEqual(groups(LONG.repeat(9)), [15, 14, 14])
})

test('an answer that was cut off is asked again in halves', () => withStore(async store => {
  const cut = fakeGemini({ fail: call => (call.languages.length > 11 ? new InvalidJsonError('cut') : null) })
  const { drafts } = await run(store, await plansFor(store, ['Great party']), cut)
  assert.deepEqual(cut.calls.filter(call => call.model === 'T').map(call => call.languages.length).sort(), [10, 11, 11, 11, 21, 22])
  assert.deepEqual(cut.calls.filter(call => call.model === 'R').map(call => call.languages.length), [43, 22, 11, 11, 21, 11, 10])
  assert.deepEqual([summarize(drafts).layers, summarize(drafts).unreviewed, drafts[0].failures], [43, 0, {}])

  const refused = fakeGemini({ fail: call => (call.model === 'T' && call.languages.includes('vi') ? new InvalidJsonError('no') : null) })
  const { drafts: [draft] } = await run(store, await plansFor(store, ['Great party'], { redo: true }), refused)
  assert.ok(draft.failures.vi && Object.keys(draft.failures).length <= 6)
  assert.equal(Object.keys(draft.languages).length + Object.keys(draft.failures).length, 43)
}))

test('languages the reviewer left out are asked once more', () => withStore(async store => {
  const gemini = fakeGemini()
  const lazy = { factory: options => { const client = gemini.factory(options); return { ...client, generateJson: async request => {
    const answer = await client.generateJson(request)
    if (options.models[0] === 'R' && gemini.calls.at(-1).languages.length === 43) delete answer.json.vi
    return answer
  } } } }
  const { drafts } = await run(store, await plansFor(store, ['Great party']), lazy)
  assert.deepEqual(gemini.calls.filter(call => call.model === 'R').map(call => call.languages.length), [43, 1])
  assert.equal(drafts[0].languages.vi.layers.Text_0.review.ok, true)
}))

test('languages the reviewer never answers stay open for the next run', () => withStore(async store => {
  const gemini = fakeGemini()
  const lazy = { factory: options => { const client = gemini.factory(options); return { ...client, generateJson: async request => {
    const answer = await client.generateJson(request)
    if (options.models[0] === 'R') for (const language of ['vi', 'de', 'fr']) delete answer.json[language]
    return answer
  } } } }
  const { drafts } = await run(store, await plansFor(store, ['Great party']), lazy)
  assert.deepEqual(gemini.calls.filter(call => call.model === 'R').map(call => call.languages.length), [43, 2, 1, 1, 1, 1])
  assert.equal(summarize(drafts).unreviewed, 3)
  const [plan] = await plansFor(store, ['Great party'])
  assert.deepEqual([plan.status, plan.review], ['done', 3])
  const old = plan.draft
  for (const language of ['vi', 'de', 'fr']) old.languages[language].layers.Text_0.review = { back: '', ok: null, issue: 'AI kiểm tra không trả lời', model: 'R' }
  await store.save(old)
  assert.equal((await plansFor(store, ['Great party']))[0].review, 3)
  assert.equal(summarize((await run(store, await plansFor(store, ['Great party']), fakeGemini())).drafts).unreviewed, 0)
}))

const overloaded = () => Object.assign(new Error('This model is currently experiencing high demand'), { status: 503 })

test('an overloaded model rests and the next one takes over', () => withStore(async store => {
  const gemini = fakeGemini({ fail: call => (call.model === 'A' ? overloaded() : null) })
  const { drafts, stopped, waiting } = await runChain(store, await plansFor(store, ['Great party']), gemini)
  assert.deepEqual([modelsIn(drafts[0]), stopped, waiting, drafts[0].failures], [['B'], [], [], {}])
}))

test('a model that does not answer in time is replaced without asking it again', () => withStore(async store => {
  const gemini = fakeGemini({ fail: call => (call.model === 'A' ? new RequestTimeoutError('A', 180000) : null) })
  const { drafts, waiting } = await runChain(store, await plansFor(store, ['Great party']), gemini)
  assert.deepEqual([modelsIn(drafts[0]), waiting, drafts[0].failures], [['B'], [], {}])
  assert.equal(gemini.calls.filter(call => call.model === 'A').length, 1)
}))

test('when every model is overloaded it waits a little, then stops', () => withStore(async store => {
  let now = 0
  const time = { clock: () => now, sleep: async ms => { now += ms } }
  const busyUntil = minutes => fakeGemini({ fail: call => (call.model === 'T' && now < minutes * 60000 ? overloaded() : null) })
  const go = async (minutes, options) => runPlans({ plans: await plansFor(store, ['Great party'], options), config, store, geminiFactory: busyUntil(minutes).factory, log: () => {}, ...time })
  const short = await go(4)
  assert.deepEqual([summarize(short.drafts).layers, short.stopped], [43, []])
  assert.ok(now >= 4 * 60000 && now < 10 * 60000)
  now = 0
  const long = await go(600, { redo: true })
  assert.deepEqual([long.busy, long.waiting.length], [['T'], 1])
  assert.ok(now >= 75 * 60000 && now < 90 * 60000)
  assert.deepEqual(long.failures, { T: 5 })
}))

test('a model that is no longer free is left out instead of failing the poster', () => withStore(async store => {
  const gemini = fakeGemini({ fail: call => (call.model === 'A' ? Object.assign(new Error('{"error":{"code":400,"status":"FAILED_PRECONDITION","message":"enable billing"}}'), { status: 400 }) : null) })
  const { drafts, missing } = await runChain(store, await plansFor(store, ['Great party']), gemini)
  assert.deepEqual([modelsIn(drafts[0]), missing, drafts[0].failures], [['B'], ['A'], {}])
}))

test('strong models are asked once and carefully, lite models faster and again', async () => {
  const options = {}
  let running = 0
  let most = 0
  let fail = false
  const pool = createModelPool({
    config: { apiKey: 'k', rpm: 5, models: ['A', 'B'], reviewModels: ['x-lite'] }, log: () => {}, onEvent: () => {},
    geminiFactory: ({ models: [model], rpm, maxAttempts }) => {
      options[model] = [rpm, maxAttempts]
      return { stats: () => ({}), generateJson: async () => {
        most = Math.max(most, ++running)
        await new Promise(resolve => setTimeout(resolve, 5))
        running--
        if (fail) throw overloaded()
        return { json: {}, model }
      } }
    },
  })
  const { gemini } = await pool.pick('translate')
  await pool.pick('review')
  assert.deepEqual(options, { A: [5, 1], 'x-lite': [12, 3] })

  const ask = count => Promise.allSettled(Array.from({ length: count }, () => gemini.generateJson({})))
  const first = ask(3)
  assert.equal((await pool.pick('translate')).model, 'B')
  assert.ok((await first).every(result => result.status === 'fulfilled'))
  assert.equal(most, 2)
  fail = true
  await ask(6)
  assert.deepEqual(pool.failures(), { A: 2 })
  assert.equal((await pool.pick('translate')).model, 'B')
})

test('templates are left alone when no model is left', () => withStore(async store => {
  const jobs = Array.from({ length: 30 }, (_, index) => ({ categoryKey: 'Party', category: 'Party', zip: `${index}.zip` }))
  const plans = await planJobs({ jobs, store, publishedOf: () => ({}), load: async () => ({ layers: layersOf(['Great party']), preview: null }) })
  const logs = []
  const run = model => runPlans({ plans, config: chain, store, log: line => logs.push(line), geminiFactory: fakeGemini({ fail: call => (model(call.model) ? quotaOf(call.model) : null) }).factory })
  const { notReached, waiting, drafts } = await run(model => model !== 'R')
  assert.ok(notReached >= 12)
  assert.equal(notReached + waiting.length, 30)
  assert.equal(drafts.some(draft => Object.keys(draft.languages).length), false)
  assert.ok(logs.length < 50)
}))

test('reading stops once enough templates need work', () => withStore(async store => {
  const read = []
  const jobs = Array.from({ length: 40 }, (_, index) => ({ categoryKey: 'Party', category: 'Party', zip: `${index}.zip` }))
  const plan = max => planJobs({ jobs, max, store, publishedOf: () => ({}), onRead: (...args) => read.push(args),
    load: async ({ zip }) => ({ layers: layersOf([Number.parseInt(zip, 10) < 3 ? '2026' : 'Great party']), preview: null }) })
  const plans = await plan(2)
  assert.ok(plans.length < 15)
  assert.deepEqual(plans.filter(item => hasWork(item)).slice(0, 2).map(item => item.zip), ['3.zip', '4.zip'])
  assert.deepEqual(read.at(-1), [plans.length, 40])
  assert.equal((await plan()).length, 40)
}))

test('layers already on Firebase are not translated again', () => withStore(async store => {
  const [plan] = await plansFor(store, ['Great party'], { publishedOf: () => ({ vi: { Text_0: { text: 'Tiệc' } } }) })
  assert.equal(plan.targets.vi, undefined)
  assert.equal(Object.keys(plan.targets).length, 42)
}))

test('the Excel file has one row per translated layer', () => withStore(async store => {
  const { drafts } = await run(store, await plansFor(store, ['Great <party>']), fakeGemini())
  const rows = exportRows(drafts)
  assert.equal(rows.length, 43)
  const sheet = new AdmZip(buildWorkbook(rows)).readAsText('xl/worksheets/sheet1.xml')
  assert.ok(sheet.includes('Great &lt;party&gt;'))
  assert.equal(layersFor(contextOf('Great <party>'), 'vi').length, 1)
}))
