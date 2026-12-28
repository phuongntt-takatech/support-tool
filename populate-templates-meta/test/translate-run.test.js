import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { QuotaExhaustedError } from '../lib/gemini.js'
import { classifyLayers } from '../lib/translate/classify.js'
import { readTranslateConfig } from '../lib/translate/config.js'
import { buildContext, layersFor } from '../lib/translate/context.js'
import { buildWorkbook, exportRows } from '../lib/translate/export.js'
import { LANGUAGE_CODES } from '../lib/translate/languages.js'
import { translateRequest } from '../lib/translate/prompt.js'
import { planJobs, runPlans, summarize } from '../lib/translate/run.js'
import { createStore } from '../lib/translate/store.js'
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
  assert.deepEqual(readTranslateConfig({ GEMINI_API_KEY: 'k' }), { apiKey: 'k', rpm: 5, model: 'gemini-3.8-flash', reviewModel: 'gemini-3.6-flash' })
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
  assert.deepEqual(gemini.calls.map(call => call.model).sort(), ['R', 'R', 'R', 'T', 'T', 'T'])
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
  const first = await run(store, await plansFor(store, ['Great party']), limited)
  assert.deepEqual(first.stopped, ['T'])
  const [plan] = await plansFor(store, ['Great party'])
  assert.equal(Object.keys(plan.targets).length, 28)
  const rest = await run(store, [plan], fakeGemini())
  assert.equal(summarize(rest.drafts).layers, LANGUAGE_CODES.length)
}))

test('other failures are recorded and only retried on request', () => withStore(async store => {
  const failing = fakeGemini({ fail: call => (call.model === 'T' && call.languages.includes('vi') ? new Error('refused') : null) })
  const result = await run(store, await plansFor(store, ['Great party']), failing)
  assert.equal(summarize(result.drafts).failedLanguages, 14)
  const [plan] = await plansFor(store, ['Great party'])
  assert.deepEqual([plan.status, plan.failed.length], ['failed', 14])
  assert.equal(Object.keys((await plansFor(store, ['Great party'], { retryFailed: true }))[0].targets).length, 14)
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
