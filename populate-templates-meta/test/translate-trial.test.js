import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyLayers } from '../lib/translate/classify.js'
import { buildContext } from '../lib/translate/context.js'
import { applyCorrections, parseCorrections } from '../lib/translate/corrections.js'
import { estimateAll, evaluateTrials, judge, measureQuality, measureUsage, priceOf, sharedPairs } from '../lib/translate/evaluate.js'
import { loadFontSupport } from '../lib/translate/fonts.js'
import { compareData } from '../lib/translate/report/compare.js'
import { runPlans } from '../lib/translate/run.js'
import { buildSample, chooseSample, describeTemplate, sampleGroup } from '../lib/translate/sample.js'
import { createStore, newDraft } from '../lib/translate/store.js'
import { createRunLog, readRuns, readTrial, saveTrial, trialDir, trialSetup } from '../lib/translate/trial.js'

const fonts = await loadFontSupport()
const contextOf = (texts, zip = 'a.zip', category = 'Party') => buildContext({
  category, zip, layers: classifyLayers(texts.map((text, index) => ({ id: `Text_${index}`, fontName: 'BEBAS.ttf', text }))),
})
const template = (categoryKey, zip, texts) => describeTemplate({ categoryKey, category: categoryKey, zip, context: contextOf(texts, zip, categoryKey) })
async function withFolder(action) {
  const folder = await mkdtemp(join(tmpdir(), 'trial-'))
  try { await action(folder) } finally { await rm(folder, { recursive: true, force: true }) }
}

test('the sample covers each kind of difficulty and avoids copies', () => {
  const list = [
    template('Easy', 'easy.zip', ['Hello there']),
    template('Shop', 'many.zip', Array.from({ length: 14 }, (_, index) => `Offer ${'abcdefghijklmn'[index]}bc`)),
    template('Shop', 'copy.zip', Array.from({ length: 14 }, (_, index) => `Offer ${'abcdefghijklmn'[index]}bc`)),
    template('Text', 'long.zip', [Array(30).fill('word').join(' ')]),
    template('Tet', 'viet.zip', ['Chúc mừng năm mới đến']),
    template('None', 'none.zip', ['50%']),
  ]
  const chosen = chooseSample(list, { size: 4 })
  assert.deepEqual(chosen.map(item => item.zip).sort(), ['easy.zip', 'long.zip', 'many.zip', 'viet.zip'].map(zip => (zip === 'many.zip' ? 'copy.zip' : zip)).sort())
  assert.deepEqual(chosen.find(item => item.zip === 'viet.zip').reasons, ['gốc không phải tiếng Anh'])
  assert.ok(!chooseSample(list, { size: 4, skip: ['copy.zip'] }).some(item => item.zip === 'copy.zip'))
  assert.deepEqual(chooseSample([...list].reverse(), { size: 4 }), chosen)
  const { population } = buildSample(list)
  assert.deepEqual([population.templates, population.withText], [6, 5])
})

test('at most two templates of one category are chosen', () => {
  const list = Array.from({ length: 6 }, (_, index) => template('Shop', `${index}.zip`, [`Text number ${'abcdef'[index]}x`]))
  assert.equal(chooseSample(list).length, 2)
})

test('the parts of the sample do not overlap where they should not', () => {
  const sample = { templates: Array.from({ length: 20 }, (_, index) => index) }
  assert.deepEqual([sampleGroup(sample, 'compare').length, sampleGroup(sample, 'image'), sampleGroup(sample, 'rest').length], [5, [0, 1], 15])
  assert.throws(() => sampleGroup(sample, 'constructor'), /--sample must be/)
})

test('a trial stays in its own folder and keeps one setup', () => withFolder(async folder => {
  for (const name of ['../draft', 'A', '', 'a/b', '-a', '.']) assert.throws(() => trialDir(folder, name), /--trial/)
  const directory = trialDir(folder, 'a')
  const defaults = { model: 'T', reviewModel: 'R' }
  assert.equal(await readTrial(directory), null)
  const setup = trialSetup(null, { model: 'lite', noImage: true }, defaults)
  assert.deepEqual(setup, { model: 'lite', reviewModel: 'R', image: false })
  await saveTrial(directory, setup)
  const saved = await readTrial(directory)
  assert.deepEqual(trialSetup(saved, {}, defaults), setup)
  assert.throws(() => trialSetup(saved, { model: 'T' }, defaults), /already uses lite/)
  assert.throws(() => trialSetup({ ...saved, image: true }, { noImage: true }, defaults), /already uses/)
  assert.throws(() => trialSetup(null, { model: 'R' }, defaults), /must differ/)
}))

test('a run records its requests, tokens and time', () => withFolder(async folder => {
  const context = contextOf(['Great party'])
  const draft = newDraft({ categoryKey: 'Party', zipKey: 'a_zip', context })
  const geminiFactory = ({ models: [model] }) => {
    const stats = { requests: 0, promptTokens: 0, outputTokens: 0, thoughtsTokens: 0 }
    return {
      stats: () => ({ ...stats }),
      generateJson: async () => {
        stats.requests++; stats.promptTokens += 100; stats.outputTokens += 10; stats.thoughtsTokens += 5
        return { model, json: model === 'T' ? { vi: { Text_0: 'Tiệc vui' } } : { vi: { Text_0: { back: 'Fun party', ok: true } } } }
      },
    }
  }
  let time = 0
  await runPlans({
    plans: [{ category: 'Party', zip: 'a.zip', context, draft, preview: null, targets: { vi: ['Text_0'] }, review: 0 }],
    config: { model: 'T', reviewModel: 'R', rpm: 5 }, store: createStore(join(folder, 'draft')), log: () => {}, geminiFactory,
    clock: () => (time += 60000), onUsage: await createRunLog(folder, { model: 'T' }),
  })
  const runs = await readRuns(folder)
  assert.equal(runs.length, 1)
  assert.deepEqual([runs[0].model, runs[0].translate, runs[0].review], ['T', { requests: 1, input: 100, output: 15 }, { requests: 1, input: 100, output: 15 }])
  const usage = measureUsage([runs[0], runs[0]])
  assert.deepEqual([usage.runs, usage.translate.requests, usage.minutes > 0], [2, 2, true])
}))

const reviewed = (text, ok = true) => ({ text, review: { back: 'x', ok, issue: ok ? '' : 'sai nghĩa' } })
function draftWith(languages) {
  const context = contextOf(['Great food', 'Good music'])
  const draft = newDraft({ categoryKey: 'Party', zipKey: 'a_zip', context })
  for (const [language, [first, second]] of Object.entries(languages)) draft.languages[language] = { layers: { Text_0: first, Text_1: second }, issues: [], fontChanges: [] }
  return { draft, context }
}
const correct = (item, edits, checked) => applyCorrections({ ...item, edits, checked, fonts, now: () => 'now' })

test('a correction remembers what the AI review said before it', () => {
  const item = draftWith({ vi: [reviewed('Món ngon', false), reviewed('Nhạc hay')] })
  correct(item, { vi: { Text_0: { base: 'Món ngon', text: 'Đồ ăn ngon' } } }, { vi: true })
  correct(item, { vi: { Text_0: { base: 'Đồ ăn ngon', text: 'Món ăn ngon' } } })
  const { layers, checked } = item.draft.languages.vi
  assert.deepEqual([layers.Text_0.was.review.ok, layers.Text_0.before, checked], [false, 'Món ngon', 'now'])
  correct(item, {}, { vi: false })
  assert.equal(item.draft.languages.vi.checked, undefined)
})

test('a language with a refused correction is not marked as checked', () => {
  const item = draftWith({ vi: [reviewed('Món ngon'), reviewed('Nhạc hay')] })
  assert.equal(correct(item, { vi: { Text_0: { base: 'Món ngon', text: '' } } }, { vi: true, xx: true }).checked, 0)
  assert.equal(item.draft.languages.vi.checked, undefined)
})

test('corrections only fit the trial they were made for', () => {
  const file = trial => JSON.stringify({ kind: 'translate-corrections', version: 1, ...(trial ? { trial } : {}), templates: [] })
  assert.deepEqual([parseCorrections(file()), parseCorrections(file('a'), 'a')], [[], []])
  assert.throws(() => parseCorrections(file('a')), /--trial a/)
  assert.throws(() => parseCorrections(file(), 'a'), /main draft/)
  assert.throws(() => parseCorrections(file('b'), 'a'), /--trial b/)
})

test('only languages a person finished count for the review numbers', () => {
  const item = draftWith({ vi: [reviewed('Món ngon', false), reviewed('Nhạc hay')], es: [reviewed('Comida rica', false), reviewed('Buena música')], id: [reviewed('Makanan enak'), reviewed('Musik bagus', false)] })
  correct(item, { vi: { Text_0: { base: 'Món ngon', text: 'Đồ ăn ngon' }, Text_1: { base: 'Nhạc hay', text: 'Nhạc sôi động' } }, id: {} }, { vi: true, id: true })
  const quality = measureQuality([item.draft], sharedPairs([{ drafts: [item.draft] }]))
  assert.deepEqual([quality.texts, quality.doubted, quality.edited], [6, 3, 2])
  const { texts, edited, judged, caught, flagged, flaggedRight } = quality.checked
  assert.deepEqual({ texts, edited, judged, caught, flagged, flaggedRight }, { texts: 4, edited: 2, judged: 2, caught: 1, flagged: 2, flaggedRight: 1 })
  const verdicts = judge(quality)
  assert.deepEqual([verdicts.blocked.result, verdicts.edited.result, verdicts.edited.language, verdicts.caught.result], ['pass', 'fail', 'vi', 'pass'])
})

test('without a reviewer the verdict stays open', () => {
  const { draft } = draftWith({ vi: [reviewed('Món ngon'), reviewed('Nhạc hay')] })
  const verdicts = judge(measureQuality([draft], sharedPairs([{ drafts: [draft] }])))
  assert.deepEqual([verdicts.edited.result, verdicts.caught.result], ['none', 'none'])
})

const RUN = { durationMs: 60000, resentTexts: 0, translate: { requests: 1, input: 1000, output: 200 }, review: { requests: 1, input: 500, output: 100 } }

test('the estimate scales input by template and output by text', () => {
  const { draft } = draftWith({ vi: [reviewed('Món ngon'), reviewed('Nhạc hay')] })
  const estimate = estimateAll({
    usage: measureUsage([RUN]), drafts: [draft], setup: { model: 'gemini-3.8-flash', reviewModel: 'unknown' }, population: { withText: 10, texts: 1000 }, rpm: 5, date: '2027-02-01',
  })
  assert.equal(estimate.translate.requests, 430)
  assert.ok(Math.abs(estimate.translate.cost - (430000 * 1.5 + 100000 * 7.5) / 1e6) < 1e-9)
  assert.equal(estimate.review.cost, null)
  assert.equal(priceOf('gemini-3.8-flash', '2026-12-28').input, 0.75)
})

test('trials are compared on what they share', () => {
  const a = draftWith({ vi: [reviewed('Món ngon'), reviewed('Nhạc hay')], es: [reviewed('Comida rica'), reviewed('Buena música')] }).draft
  const b = draftWith({ vi: [reviewed('Đồ ăn ngon'), reviewed('Nhạc hay')] }).draft
  const setup = { model: 'gemini-3.8-flash', reviewModel: 'gemini-3.6-flash', image: true }
  const trials = [{ name: 'a', setup, drafts: [a], runs: [RUN] }, { name: 'b', setup, drafts: [b], runs: [] }]
  const population = { withText: 10, texts: 1000 }
  const evaluation = evaluateTrials(trials, { population, rpm: 5, date: '2027-01-01' })
  assert.deepEqual(evaluation.trials.map(trial => trial.quality.texts), [2, 2])
  assert.equal(evaluation.trials[1].estimate.translate, null)
  const data = compareData({ trials, evaluation, population, rpm: 5 })
  assert.deepEqual(data.languages.map(item => item.code), ['vi'])
  assert.deepEqual(data.templates[0].rows.vi[0].answers.map(answer => answer.text), ['Món ngon', 'Đồ ăn ngon'])
})
