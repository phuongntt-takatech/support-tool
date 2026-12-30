import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyLayers } from '../lib/translate/classify.js'
import { buildContext } from '../lib/translate/context.js'
import { applyCorrections, parseCorrections } from '../lib/translate/corrections.js'
import { loadFontSupport } from '../lib/translate/fonts.js'
import { indexData, renderPage, templateData } from '../lib/translate/report/build.js'
import { findFontFiles, writeReport } from '../lib/translate/report/write.js'
import { newDraft, planTemplate } from '../lib/translate/store.js'
import { pendingReview, updateFonts } from '../lib/translate/translate.js'
import { verifyLayer } from '../lib/translate/verify.js'

const fonts = await loadFontSupport()

function sample(texts, translations) {
  const context = buildContext({
    category: 'Party', zip: 'a.zip', layers: classifyLayers(texts.map((text, index) => ({ id: `Text_${index}`, fontName: 'BEBAS.ttf', text }))),
  })
  const draft = newDraft({ categoryKey: 'Party', zipKey: 'a_zip', context })
  for (const [language, values] of Object.entries(translations)) {
    const entry = draft.languages[language] = { layers: {}, issues: [], fontChanges: [] }
    for (const layer of context.layers.filter(item => item.translate)) {
      const { text, issues } = verifyLayer(layer, language, values[layer.id])
      entry.issues.push(...issues)
      if (text !== null) entry.layers[layer.id] = { text, model: 'T', review: { back: 'x', ok: true, issue: '', model: 'R' } }
    }
  }
  updateFonts({ context, draft, fonts })
  return { context, draft }
}
const correct = (item, edits) => applyCorrections({ ...item, edits, fonts, now: () => 'now' })

test('a correction replaces the text, its issues and its font', () => {
  const item = sample(['Join us now'], { es: { Text_0: 'Join us now' } })
  assert.equal(item.draft.languages.es.issues[0].code, 'identical')
  assert.equal(correct(item, { es: { Text_0: { base: 'Join us now', text: ' ¡Únete ya! ' } } }).applied, 1)
  const { layers, issues, fontChanges } = item.draft.languages.es
  assert.deepEqual([layers.Text_0.text, layers.Text_0.edited, layers.Text_0.before, layers.Text_0.review], ['¡Únete ya!', true, 'Join us now', undefined])
  assert.deepEqual([issues, fontChanges.length, Boolean(layers.Text_0.font)], [[], 1, true])
})

test('a correction that would block publishing is refused', () => {
  const item = sample(['Join us\nat 8 PM'], { vi: { Text_0: 'Tham gia\nlúc 8 giờ tối' } })
  const base = 'Tham gia\nlúc 8 giờ tối'
  const reasons = text => correct(item, { vi: { Text_0: { base, text } } }).rejected.map(entry => entry.reason)
  assert.match(reasons('Tham gia lúc 8 giờ tối')[0], /Sai số dòng/)
  assert.match(reasons('Tham gia\nlúc 9 giờ tối')[0], /số/)
  assert.match(reasons('')[0], /rỗng/)
  assert.equal(item.draft.languages.vi.layers.Text_0.text, base)
})

test('old, repeated and unknown corrections are handled', () => {
  const item = sample(['Join us'], { vi: { Text_0: 'Tham gia' } })
  assert.equal(correct(item, { vi: { Text_0: { base: 'Tham gia', text: 'Đến ngay' } } }).applied, 1)
  assert.equal(correct(item, { vi: { Text_0: { base: 'Tham gia', text: 'Đến ngay' } } }).unchanged, 1)
  assert.match(correct(item, { vi: { Text_0: { base: 'Tham gia', text: 'Mời bạn' } } }).rejected[0].reason, /bản nháp đã đổi/)
  assert.equal(correct(item, { xx: { Text_0: { base: '', text: 'a' } }, vi: { Text_9: { base: '', text: 'a' } }, __proto__x: {} }).rejected.length, 2)
  assert.equal(correct(item, { vi: { Text_0: { base: 'Đến ngay', text: 'Mời bạn' } } }).applied, 1)
  assert.equal(item.draft.languages.vi.layers.Text_0.before, 'Tham gia')
})

test('a missing translation can be typed in and stacked text is laid out again', () => {
  const missing = sample(['Join us'], { vi: {} })
  assert.equal(correct(missing, { vi: { Text_0: { base: '', text: 'Tham gia' } } }).applied, 1)
  assert.deepEqual(missing.draft.languages.vi.issues, [])
  const stacked = sample(['P\na\nr\nt\ny'], { vi: { Text_0: 'Tiệc' } })
  assert.equal(correct(stacked, { vi: { Text_0: { base: 'Tiệc', text: 'Hội' } } }).applied, 1)
  assert.equal(stacked.draft.languages.vi.layers.Text_0.text, 'H\nộ\ni')
})

test('corrected text is not translated, reviewed or replaced by accident', () => {
  const item = sample(['Join us'], { vi: { Text_0: 'Tham gia' } })
  correct(item, { vi: { Text_0: { base: 'Tham gia', text: 'Đến ngay' } } })
  assert.deepEqual(pendingReview(item.draft), {})
  assert.equal(planTemplate({ ...item, retryFailed: true }).targets.vi, undefined)
  assert.equal(planTemplate({ ...item, redo: true }).status, 'edited')
  assert.equal(planTemplate({ ...item, redo: true, discardEdits: true }).status, 'translate')
})

test('only files made by the report are accepted', () => {
  assert.throws(() => parseCorrections('x'), /JSON/)
  assert.throws(() => parseCorrections('{}'), /corrections file/)
  assert.throws(() => parseCorrections('{"kind":"translate-corrections","version":1,"templates":[{}]}'), /incomplete/)
})

test('the report data shows issues, font changes and what is missing', () => {
  const { draft } = sample(['Great party', '50%'], { ru: { Text_0: 'Отличная вечеринка' }, vi: {} })
  const page = templateData(draft, { image: null, fontFiles: { 'BEBAS.ttf': 'a.ttf' } })
  const row = page.languages.ru.rows[0]
  assert.equal(row.change.from, 'BEBAS.ttf')
  assert.ok(row.change.missing.includes('О'))
  assert.deepEqual(page.fonts, { 'BEBAS.ttf': 'a.ttf' })
  assert.deepEqual([page.languages.vi.rows[0].errors, page.notTranslated.length], [['Thiếu bản dịch'], 42])
  const index = indexData([page], 'now')
  assert.deepEqual([index.templates[0].done, index.templates[0].errors], [1, 1])
  assert.equal(index.languages.find(item => item.code === 'ru').layers, 1)
  assert.deepEqual(index.templates[0].blocked, [{ text: 'Great party', reason: 'Thiếu bản dịch', languages: ['vi'] }])
})

test('a blocked text is listed once with its reason, a way to fix it and its languages', () => {
  const { draft } = sample(['Join us\nat 8 PM'], { vi: { Text_0: 'Tham gia lúc 8 giờ tối' }, pl: { Text_0: 'Dołącz o 20:00' }, de: { Text_0: 'Komm vorbei\num 20 Uhr' } })
  const [item, ...others] = templateData(draft, { image: null, fontFiles: {} }).blocked
  assert.deepEqual([others.length, item.layer, item.reason, item.languages.map(({ code }) => code)], [0, 'Text_0', 'Sai số dòng', ['pl', 'vi']])
  assert.match(item.fix, /số dòng/)
  assert.equal(item.languages[0].detail, 'cần 2, có 1')
})

test('template text cannot break out of the page', () => {
  const html = renderPage({ title: '<b>', script: 'x.js', data: { text: '</script><script>alert(1)</script>' }, root: '' })
  assert.ok(!html.includes('<script>alert'))
  assert.ok(html.includes('<title>&lt;b&gt;</title>'))
})

test('the report is written with the fonts it needs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'report-'))
  try {
    const folder = join(root, 'pm', 'asset_resource', 'src', 'main', 'assets', 'fonts')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'BEBAS.ttf'), 'font')
    await writeFile(join(folder, 'Unused.ttf'), 'font')
    const { draft } = sample(['Join us'], { vi: { Text_0: 'Tham gia' } })
    const directory = join(root, 'report')
    const { file, missingFonts } = await writeReport({ directory, drafts: [draft], fontPaths: await findFontFiles(join(root, 'pm')) })
    assert.match(await readFile(file, 'utf8'), /index-page\.js/)
    assert.equal((await readdir(join(directory, 'fonts'))).length, 1)
    assert.equal((await readdir(join(directory, 'templates'))).length, 1)
    assert.ok(!missingFonts.includes('BEBAS.ttf'))
    assert.deepEqual(await findFontFiles(join(root, 'none')), {})
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
