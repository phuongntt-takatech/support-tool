import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { classifyLayers } from '../lib/translate/classify.js'
import { buildContext, GLOSSARY, hashText } from '../lib/translate/context.js'
import { TRANSLATIONS_PATH } from '../lib/translate/firebase.js'
import { loadFontSupport } from '../lib/translate/fonts.js'
import { LANGUAGE_CODES } from '../lib/translate/languages.js'
import { runTranslateItem } from '../lib/translate/menu.js'
import { assertSafeUpdates, mergePlans, planPublish, publishUpdates } from '../lib/translate/publish.js'
import { newDraft } from '../lib/translate/store.js'
import { verifyLayer } from '../lib/translate/verify.js'

const fonts = await loadFontSupport()
const ROOT = 'poster-app/debug-template-translations'
const categories = [{ key: 'Party', title: 'Party', zips: ['a.zip', 'b.zip'] }]
const good = { Text_0: { text: 'Tiệc' } }

/** Behaves like Realtime Database: update() replaces each path as a whole and null deletes it. */
function fakeDb(data) {
  const state = structuredClone(data)
  const calls = []
  const walk = path => path.split('/').reduce((node, key) => node?.[key], state)
  return {
    state,
    calls,
    ref: path => ({
      once: async () => ({ val: () => structuredClone(walk(path) ?? null) }),
      update: async updates => {
        calls.push(path)
        for (const [relative, value] of Object.entries(updates)) {
          const keys = `${path}/${relative}`.split('/')
          const last = keys.pop()
          let node = state
          for (const key of keys) node = node[key] ??= {}
          if (value === null) delete node[last]
          else node[last] = structuredClone(value)
        }
      },
    }),
  }
}

const existing = () => ({
  'other-app': { keep: 1 },
  'poster-maker': {
    'debug-template-tree': [{ title: 'Party', templates: ['a.zip', 'b.zip'] }],
    'template-tree': [{ title: 'Party', templates: ['a.zip'] }],
    'template-meta': { base: { Party: { a_zip: { displayName: 'P' } } } },
    'template-translations': { vi: { Party: { a_zip: { Text_0: { text: 'production' } } } } },
    'template-version': 7,
  },
  'poster-app': {
    'debug-template-meta': { base: { Party: { a_zip: { displayName: 'A' } } }, translations: { vi: { Party: { a_zip: { displayName: 'B' } } } } },
    'debug-template-translations': { vi: { Party: { b_zip: { Text_0: { text: 'cũ' } } }, Other: { c_zip: { Text_0: { text: 'khác' } } } } },
  },
})

const readFrom = db => async paths => Object.fromEntries(await Promise.all(paths.map(async path => [path, (await db.ref(`${ROOT}/${path}`).once('value')).val()])))
const planOf = values => ({ ...mergePlans([]), ...values })
async function publish(db, plan, options = {}) {
  const read = readFrom(db)
  const backups = []
  const before = options.before ?? await read(Object.keys({ ...plan.add, ...plan.replace }))
  const result = await publishUpdates({ db, plan, categories, before, read, backup: async record => backups.push(record), ...options })
  return { ...result, backups }
}

test('publishing adds entries and leaves every other node untouched', async () => {
  const db = fakeDb(existing())
  const { written, backups } = await publish(db, planOf({ add: { 'vi/Party/a_zip': good, 'de/Party/a_zip': { Text_0: { text: 'Party', font: 'default' } } } }))
  assert.equal(written, 2)
  const expected = existing()
  expected['poster-app']['debug-template-translations'].vi.Party.a_zip = good
  expected['poster-app']['debug-template-translations'].de = { Party: { a_zip: { Text_0: { text: 'Party', font: 'default' } } } }
  assert.deepEqual(db.state, expected)
  assert.deepEqual([...new Set(db.calls)], [ROOT])
  assert.deepEqual(backups[0].before, { 'vi/Party/a_zip': null, 'de/Party/a_zip': null })
})

test('a wrong path or value stops everything before the first write', async () => {
  const bad = {
    'one level': ['vi', good],
    'parent of a template': ['vi/Party', { a_zip: good }],
    'too deep': ['vi/Party/a_zip/Text_0', { text: 'x' }],
    'absolute path': ['poster-maker/debug-template-tree/0', good],
    'empty path': ['', good],
    'leading slash': ['/vi/Party', good],
    'parent traversal': ['../debug-template-tree/0', good],
    'unknown language': ['xx/Party/a_zip', good],
    'app language code': ['in/Party/a_zip', good],
    'unknown category': ['vi/Partyy/a_zip', good],
    'unknown template': ['vi/Party/z_zip', good],
    'unencoded template': ['vi/Party/a.zip', good],
    'null deletes': ['vi/Party/a_zip', null],
    'empty deletes': ['vi/Party/a_zip', {}],
    'empty text': ['vi/Party/a_zip', { Text_0: { text: ' ' } }],
    'extra field': ['vi/Party/a_zip', { Text_0: { text: 'x', review: {} } }],
    'plain text': ['vi/Party/a_zip', 'x'],
  }
  for (const [name, [path, value]] of Object.entries(bad)) {
    const db = fakeDb(existing())
    await assert.rejects(publish(db, planOf({ add: { 'de/Party/a_zip': good, [path]: value } }), { before: {}, read: async () => ({}) }), /Refusing to write/, name)
    assert.deepEqual(db.calls, [], name)
    assert.deepEqual(db.state, existing(), name)
  }
})

test('nothing is written when Firebase changed after the preview', async () => {
  const db = fakeDb(existing())
  await assert.rejects(publish(db, planOf({ add: { 'vi/Party/b_zip': good } }), { before: { 'vi/Party/b_zip': null } }), /changed since the preview/)
  await assert.rejects(publish(db, planOf({ add: { 'vi/Party/b_zip': good } })), /already exists/)
  assert.deepEqual(db.state, existing())
})

test('nothing is written when the backup fails', async () => {
  const db = fakeDb(existing())
  await assert.rejects(publish(db, planOf({ add: { 'vi/Party/a_zip': good } }), { backup: async () => { throw new Error('disk full') } }), /disk full/)
  assert.deepEqual(db.state, existing())
})

test('replacing keeps the old value in the backup', async () => {
  const db = fakeDb(existing())
  const { backups } = await publish(db, planOf({ replace: { 'vi/Party/b_zip': good } }))
  assert.deepEqual(backups[0].before['vi/Party/b_zip'], { Text_0: { text: 'cũ' } })
  assert.deepEqual(db.state['poster-app']['debug-template-translations'].vi, { Party: { b_zip: good }, Other: { c_zip: { Text_0: { text: 'khác' } } } })
})

test('a value that reads back differently is reported', async () => {
  const db = fakeDb(existing())
  const silent = { ref: path => ({ ...db.ref(path), update: async () => {} }) }
  await assert.rejects(publish(db, planOf({ add: { 'vi/Party/a_zip': good } }), { db: silent }), /read back differently/)
})

test('large publishes are split and still stay in the node', async () => {
  const db = fakeDb(existing())
  await publish(db, planOf({ add: { 'vi/Party/a_zip': good, 'de/Party/a_zip': good, 'fr/Party/a_zip': good } }), { maxBytes: 50 })
  assert.deepEqual(db.calls, [ROOT, ROOT, ROOT])
})

test('there is one write to Firebase in the translate tool, and no delete', async () => {
  assert.equal(TRANSLATIONS_PATH, ROOT)
  const files = ['translate.js', ...(await readdir('lib/translate')).filter(name => name.endsWith('.js')).map(name => join('lib', 'translate', name))]
  const writes = []
  for (const file of files) {
    for (const match of (await readFile(file, 'utf8')).matchAll(/\.ref\([^)]*\)\s*\.(set|update|remove|push|transaction|setWithPriority)\b/g)) writes.push(`${file} ${match[1]}`)
  }
  assert.deepEqual(writes, [`${join('lib', 'translate', 'publish.js')} update`])
  assert.doesNotThrow(() => assertSafeUpdates({ 'vi/Party/a_zip': good }, categories))
})

function draftOf(texts, translations) {
  const contextOf = list => buildContext({ category: 'Party', zip: 'a.zip', layers: classifyLayers(list.map((text, index) => ({ id: `Text_${index}`, fontName: 'BEBAS.ttf', text }))) })
  const context = contextOf(texts)
  const draft = newDraft({ categoryKey: 'Party', zipKey: 'a_zip', context })
  draft.decor = Object.fromEntries(context.layers.map(layer => [layer.id, { keep: false, by: 'ai', hash: hashText(layer.text) }]))
  for (const [language, values] of Object.entries(translations)) {
    const entry = draft.languages[language] = { layers: {}, issues: [], fontChanges: [] }
    for (const [id, raw] of Object.entries(values)) {
      const { text, issues } = verifyLayer(context.layers.find(layer => layer.id === id), language, raw)
      entry.issues.push(...issues)
      if (text !== null) entry.layers[id] = { text, model: 'T', review: { back: 'x', ok: true } }
    }
  }
  return { draft, context, contextOf }
}

test('only finished languages are planned, with text and font only', () => {
  const { draft, context } = draftOf(['Join us\nat 8 PM', 'Great food'], {
    vi: { Text_0: 'Tham gia\nlúc 8 giờ tối', Text_1: 'Món ngon' },
    es: { Text_0: 'Únete\na las 8 p. m.' },
    de: { Text_0: 'Sei dabei\num 9 Uhr', Text_1: 'Gutes Essen' },
  })
  const plan = planPublish({ draft, context, published: {}, fonts })
  assert.deepEqual(Object.keys(plan.add), ['vi/Party/a_zip'])
  assert.deepEqual(Object.keys(plan.add['vi/Party/a_zip'].Text_0), ['text', 'font'])
  assert.deepEqual(plan.blocked.map(item => item.language).sort(), ['de', 'es'])
})

test('with complete only a template finished in every language is planned', () => {
  const translate = (skip = [], wrong = []) => {
    const { draft, context } = draftOf(['DJ'], {})
    for (const language of LANGUAGE_CODES.filter(code => !skip.includes(code))) {
      draft.languages[language] = { layers: { Text_0: { text: wrong.includes(language) ? 'DJ\nDJ' : GLOSSARY.find(term => term.en === 'DJ').translations[language], model: 'T', review: { back: 'x', ok: true } } }, issues: [], fontChanges: [] }
    }
    return (options, published = {}) => planPublish({ draft, context, published, fonts, ...options })
  }
  const count = plan => [Object.keys(plan.add).length, plan.held.length]
  assert.deepEqual(count(translate()({ complete: true })), [43, 0])
  assert.deepEqual([count(translate(['vi'])({})), count(translate(['vi'])({ complete: true }))], [[42, 0], [0, 1]])
  assert.deepEqual([count(translate([], ['de'])({})), count(translate([], ['de'])({ complete: true }))], [[42, 0], [0, 1]])
  assert.deepEqual(count(translate(['vi'])({ complete: true }, { vi: { Text_0: { text: 'DJ' } } })), [42, 0])
})

test('entries already on Firebase are kept unless replacing is asked for', () => {
  const { draft, context } = draftOf(['Great food'], { id: { Text_0: 'Makanan lezat' }, sw: { Text_0: 'Chakula kitamu' } })
  const published = { id: { Text_0: { text: 'Makanan enak' } }, sw: { Text_0: { text: 'Chakula kitamu' } } }
  const kept = planPublish({ draft, context, published, fonts })
  assert.deepEqual([kept.add, kept.replace, kept.existing, kept.same], [{}, {}, ['id/Party/a_zip'], ['sw/Party/a_zip']])
  assert.deepEqual(Object.keys(planPublish({ draft, context, published, fonts, replace: true }).replace), ['id/Party/a_zip'])
})

test('decoration is not published, and an undecided template waits', () => {
  const { draft, context, contextOf } = draftOf(['Great food', 'Party'], { vi: { Text_0: 'Món ngon', Text_1: 'Tiệc' } })
  draft.decor.Text_1.keep = true
  assert.deepEqual(Object.keys(planPublish({ draft, context, published: {}, fonts }).add['vi/Party/a_zip']), ['Text_0'])
  delete draft.decor
  const waiting = planPublish({ draft, context: contextOf(['Great food', 'Party']), published: {}, fonts })
  assert.deepEqual([waiting.add, waiting.blocked.length], [{}, 1])
})

test('a template whose text changed is not published', () => {
  const { draft, contextOf } = draftOf(['Great food'], { vi: { Text_0: 'Món ngon' } })
  for (const texts of [['Great drinks'], []]) {
    const plan = planPublish({ draft, context: contextOf(texts), published: {}, fonts })
    assert.deepEqual([plan.add, plan.blocked.length], [{}, 1])
  }
})

test('the translate menu runs the matching command', async () => {
  const calls = []
  const pick = async (choice, ...answers) => {
    calls.length = 0
    await runTranslateItem(choice, { ask: async () => answers.shift() ?? null, run: async args => { calls.push(args); return 0 }, log: () => {}, openReport: make => make() })
    return calls[0]
  }
  assert.deepEqual(await pick('1', ''), ['run', '--all', '--dry-run'])
  assert.deepEqual(await pick('2', 'New Year'), ['run', '--collection', 'New Year'])
  assert.deepEqual(await pick('3', ''), ['run', '--all', '--retry-failed'])
  assert.deepEqual(await pick('4'), ['report'])
  assert.deepEqual(await pick('5', '"C:\\a b\\ban-sua.json"'), ['import', 'C:\\a b\\ban-sua.json'])
  assert.deepEqual(await pick('6', 'Spa', ''), ['publish', '--collection', 'Spa', '--complete', '--dry-run'])
  assert.deepEqual(await pick('7', 'Spa', 'n'), ['publish', '--collection', 'Spa'])
  assert.deepEqual(await pick('7', '', ''), ['publish', '--all', '--complete'])
  assert.equal(await pick('7', 'Spa'), undefined)
  assert.equal(await pick('7'), undefined)
})
