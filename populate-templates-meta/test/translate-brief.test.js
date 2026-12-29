import test from 'node:test'
import assert from 'node:assert/strict'
import glossary from '../lib/translate/data/glossary.json' with { type: 'json' }
import { applyBrief, needsBrief, phrasesFor, readBrief, readPhrases } from '../lib/translate/brief.js'
import { classifyLayers } from '../lib/translate/classify.js'
import { buildContext, languageRules } from '../lib/translate/context.js'
import { applyCorrections } from '../lib/translate/corrections.js'
import { applyDecor } from '../lib/translate/decor.js'
import { loadFontSupport } from '../lib/translate/fonts.js'
import { LANGUAGE_CODES } from '../lib/translate/languages.js'
import { needsRewrite, readRequest, reviewRequest, translateRequest } from '../lib/translate/prompt.js'
import { templateData } from '../lib/translate/report/build.js'
import { newDraft } from '../lib/translate/store.js'
import { reviewTemplate } from '../lib/translate/translate.js'
import { verifyLayer } from '../lib/translate/verify.js'

const contextOf = texts => buildContext({ category: 'Wedding', zip: 'a.zip', layers: classifyLayers(texts.map((text, index) => ({ id: `Text_${index}`, fontName: 'BEBAS.ttf', text }))) })
const WEDDING = ['The', 'WEDDING', 'Celebration']
const PHRASE = { layers: ['Text_0', 'Text_1', 'Text_2'], meaning: 'the party for this wedding' }
const ANSWER = { occasion: 'wedding invitation', tone: 'elegant', summary: 'Thiệp cưới', phrases: [PHRASE], meanings: { Text_2: 'wedding reception', Text_9: 'x' }, senses: { CELEBRATION: 'party', PARTY: 'x' } }
function wedding(answer = ANSWER) {
  const context = contextOf(WEDDING)
  const draft = newDraft({ categoryKey: 'Wedding', zipKey: 'a_zip', context })
  draft.brief = readBrief({ context, answer, model: 'R', at: 'now' })
  applyBrief(context, draft)
  return { context, draft }
}
const payload = request => JSON.parse(request.parts[0].text)

test('every sense of an ambiguous word has valid text in 43 languages', () => {
  const terms = glossary.terms.filter(term => term.senses)
  assert.ok(terms.length)
  for (const { en, senses } of terms) {
    const [layer] = contextOf([en]).layers
    for (const { translations } of Object.values(senses).filter(sense => sense.translations)) {
      assert.deepEqual(Object.keys(translations).sort(), [...LANGUAGE_CODES].sort())
      for (const [language, text] of Object.entries(translations)) {
        assert.deepEqual(verifyLayer(layer, language, text).issues.filter(issue => issue.level === 'error' || ['latin', 'english'].includes(issue.code)), [], `${language} ${text}`)
      }
    }
  }
})

test('the approved word follows the sense on this poster', () => {
  const terms = answer => languageRules(wedding(answer).context, 'vi', ['Text_2']).terms
  assert.equal(terms(ANSWER).CELEBRATION, 'Tiệc mừng')
  assert.equal(terms({ ...ANSWER, senses: { CELEBRATION: 'ceremony' } }).CELEBRATION, 'Lễ kỷ niệm')
  assert.equal(terms({ ...ANSWER, senses: {} }).CELEBRATION, undefined)
  assert.equal(terms(ANSWER).WEDDING, 'Đám cưới')
})

test('unusable parts of the answer are dropped', () => {
  const { draft } = wedding({ phrases: [PHRASE, { layers: ['Text_0', 'Text_1'] }, { layers: ['Text_9', 'Text_1'] }, { layers: 'x' }, null], meanings: 5, senses: { CELEBRATION: 'constructor' } })
  assert.deepEqual([draft.brief.phrases, draft.brief.meanings, draft.brief.senses, draft.brief.occasion], [[PHRASE], {}, {}, ''])
})

test('the poster is read again only when its text changes', () => {
  const { draft } = wedding()
  assert.equal(needsBrief(contextOf(WEDDING), draft), false)
  assert.equal(needsBrief(contextOf([...WEDDING, 'Join us']), draft), true)
  assert.equal(needsBrief(contextOf(['Sale']), {}), false)
})

test('a layer kept as decoration leaves the phrase', () => {
  const { context, draft } = wedding()
  draft.decor = { Text_0: { keep: true, hash: draft.source.Text_0.hash } }
  applyDecor(context, draft)
  assert.deepEqual(phrasesFor(context, 'vi').map(phrase => phrase.text), ['WEDDING Celebration'])
})

test('the requests carry the phrase, its meaning and the layers that stay', () => {
  const { context } = wedding()
  assert.deepEqual(Object.keys(payload(readRequest({ context, poster: null, judge: [] })).choices.CELEBRATION), ['ceremony', 'party', 'festival', 'achievement'])
  const sent = payload(translateRequest({ context, preview: null, targets: { vi: ['Text_2'] }, textOf: (language, id) => ({ Text_0: 'Tiệc', Text_1: 'MỪNG' })[id] }))
  assert.deepEqual([sent.occasion, sent.phrases[0].text, sent.layers[2].meaning], ['wedding invitation', 'The WEDDING Celebration', 'wedding reception'])
  assert.deepEqual(sent.languages.vi.fixed, { Text_0: 'Tiệc', Text_1: 'MỪNG' })
  const review = payload(reviewRequest({ context, translations: { vi: { Text_2: 'x' } }, phrases: { vi: { 'phrase:1': 'x y' } } }))
  assert.deepEqual(review.languages.vi.phrases, { 'phrase:1': 'x y' })
})

test('only sentences are drafted first', () => {
  const layers = contextOf([
    'Celebrate the moments that\n shaped us and embrace brighter days ahead.', 'Come for the fun, stay for the memories!', 'The WEDDING', 'Grand Opening Sale',
    'Date: March 25th, 2026\nTime: 6:00 PM\nLocation: 45 Sunset Street, Brooklyn, NY\nDress code : Casual & Cool',
  ]).layers
  assert.deepEqual(layers.map(needsRewrite), [true, true, false, false, false])
})

test('a street address stays as it is in every script', () => {
  const context = contextOf(['Time: 6 PM\nLocation: 45 Sunset Street, Brooklyn, NY', 'Call 609-791-3583\n12 Green Street', 'Join us', '10 Feb, 7 PM, 8 Hue Street'])
  const draft = newDraft({ categoryKey: 'Wedding', zipKey: 'a_zip', context })
  draft.brief = readBrief({ context, answer: { addresses: {
    Text_0: 'Location: 45 Sunset Street, Brooklyn, NY', Text_1: 'Call 609-791-3583\n12 Green Street', Text_2: '1 Other Street', Text_3: '10 Feb, 7 PM, 8 Hue Street', Text_9: 'x',
  } } })
  assert.deepEqual(draft.brief.addresses, { Text_0: ['45 Sunset Street, Brooklyn, NY'], Text_1: ['12 Green Street'] })
  applyBrief(context, draft)
  applyBrief(context, draft)
  assert.deepEqual(context.layers.map(layer => layer.protectedParts), [['45 Sunset Street, Brooklyn, NY'], ['609-791-3583', '12 Green Street'], [], []])
  const codes = (language, text) => verifyLayer(context.layers[0], language, text).issues.map(issue => `${issue.level}:${issue.code}`)
  assert.deepEqual(codes('es', 'Hora: 6 p. m.\nLugar: 45 Sunset Street, Brooklyn, NY'), [])
  assert.deepEqual(codes('ru', 'Время: 18:00\nМесто: 45 Sunset Street, Brooklyn, NY'), [])
  assert.ok(codes('es', 'Hora: 6 p. m.\nLugar: Calle Sunset 45, Brooklyn, NY').includes('error:protected'))
  assert.equal(needsBrief(contextOf(['12 Green Street']), {}), true)
})

test('a layer that AI judged only inside its phrase is not in doubt', async () => {
  const { context, draft } = wedding()
  draft.languages.vi = { layers: { Text_0: { text: 'Tiệc' }, Text_1: { text: 'MỪNG' }, Text_2: { text: 'Đám cưới' } }, issues: [], fontChanges: [] }
  const answer = async json => {
    for (const layer of Object.values(draft.languages.vi.layers)) delete layer.review
    delete draft.languages.vi.phrases
    await reviewTemplate({ context, draft, gemini: { generateJson: async () => ({ json, model: 'R' }) }, save: async () => {} })
    const page = templateData(draft, { image: null, fontFiles: {} }).languages.vi
    return [page.stats.suspicious, page.rows.map(row => row.state)]
  }
  const id = 'phrase:Text_0+Text_1+Text_2'
  assert.deepEqual(await answer({ vi: { [id]: { back: 'The wedding party', ok: true } } }), [0, ['reviewed', 'reviewed', 'reviewed']])
  assert.deepEqual(await answer({ vi: { [id]: { back: 'x', ok: false, issue: 'Thừa ý' }, Text_0: { back: 'x', ok: false, issue: 'Sai' } } }), [2, ['reviewed', 'reviewed', 'reviewed']])
  assert.deepEqual(await answer({}), [0, ['unreviewed', 'unreviewed', 'unreviewed']])
})

test('the report reads the phrase as one text and forgets a doubt once it is corrected', async () => {
  const { context, draft } = wedding()
  const review = { back: 'x', ok: true, issue: '' }
  draft.languages.vi = { layers: { Text_0: { text: 'Lễ', review }, Text_1: { text: 'THÀNH HÔN', review }, Text_2: { text: 'Hạnh phúc', review } }, issues: [], fontChanges: [] }
  draft.languages.ja = { layers: { Text_0: { text: '結' }, Text_1: { text: '婚' }, Text_2: { text: '式' } }, issues: [], fontChanges: [] }
  const [phrase] = readPhrases(draft, 'vi')
  assert.deepEqual([phrase.text, readPhrases(draft, 'ja')[0].text], ['Lễ THÀNH HÔN Hạnh phúc', '結婚式'])
  draft.languages.vi.phrases = { [phrase.id]: { text: phrase.text, back: 'Happy wedding ceremony', ok: false, issue: 'Thừa ý "hạnh phúc"' } }
  const page = () => templateData(draft, { image: null, fontFiles: {} })
  assert.deepEqual([page().languages.vi.phrases[0].doubt, page().languages.vi.stats.suspicious, page().summary], ['Thừa ý "hạnh phúc"', 1, 'Thiệp cưới'])
  applyCorrections({ context, draft, fonts: await loadFontSupport(), edits: { vi: { Text_2: { base: 'Hạnh phúc', text: 'Tiệc mừng' } } } })
  assert.deepEqual([page().languages.vi.phrases[0].doubt, draft.languages.vi.layers.Text_2.was.review.ok], ['', false])
})
