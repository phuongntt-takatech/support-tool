import test from 'node:test'
import assert from 'node:assert/strict'
import { describeDraft, draftState, runMenuItem, runToolMenu, setupProblems } from '../lib/menu.js'
import { runTranslateMenu } from '../lib/translate/menu.js'

const draft = (extra = {}) => ({ complete: true, records: [{}, {}], failures: [], runs: [{ startedAt: '2026-10-23T03:00:00.000Z' }], ...extra })

async function choose(choice, draftValue, answers = []) {
  const calls = []
  const logs = []
  await runMenuItem(choice, {
    state: draftState(draftValue),
    ask: async () => {
      assert.ok(answers.length, 'unexpected question')
      return answers.shift()
    },
    run: async args => {
      calls.push(args.join(' '))
      return 0
    },
    log: line => logs.push(line),
    openReport: makeReport => makeReport(),
    openOutput: () => calls.push('open'),
  })
  assert.equal(answers.length, 0, 'every answer is used')
  return { calls, logs }
}

test('draftState tells apart missing, broken, unfinished, ready and published drafts', () => {
  assert.equal(draftState(null).kind, 'none')
  assert.equal(draftState(undefined).kind, 'broken')
  assert.equal(draftState({}).kind, 'broken')
  assert.equal(draftState(draft({ complete: false })).kind, 'unfinished')
  assert.equal(draftState(draft()).kind, 'ready')
  assert.equal(draftState(draft({ publishedTo: { debug: '2026-10-24T00:00:00.000Z' } })).kind, 'published')
})

test('a draft extended after it was published counts as unpublished', () => {
  const runs = [{ startedAt: '2026-10-23T03:00:00.000Z' }, { startedAt: '2026-10-25T03:00:00.000Z' }]
  assert.equal(draftState(draft({ runs, publishedTo: { debug: '2026-10-24T00:00:00.000Z' } })).kind, 'ready')
})

test('every draft state has a description', () => {
  for (const value of [null, undefined, draft(), draft({ complete: false }), draft({ publishedTo: { debug: '2026-10-24T00:00:00.000Z' } })]) {
    assert.ok(describeDraft(draftState(value)).length > 0)
  }
})

test('generate picks the flag that fits the draft and never discards unpublished work', async () => {
  assert.deepEqual((await choose('2', null, [''])).calls, ['generate --target debug'])
  assert.deepEqual((await choose('2', null, ['Sale'])).calls, ['generate --target debug --collection Sale'])
  assert.deepEqual((await choose('2', draft({ complete: false }), [''])).calls, ['generate --target debug --resume'])
  assert.deepEqual((await choose('2', draft(), ['y', ''])).calls, ['generate --target debug --resume'])
  assert.deepEqual((await choose('2', draft({ publishedTo: { debug: '2026-10-24T00:00:00.000Z' } }), [''])).calls, ['generate --target debug --regenerate'])
  assert.deepEqual((await choose('2', draft(), ['n'])).calls, [])
  assert.deepEqual((await choose('2', null, [null])).calls, [])
})

test('publish to debug is interactive and needs a finished draft', async () => {
  assert.deepEqual((await choose('4', draft())).calls, ['publish --target debug --interactive'])
  assert.deepEqual((await choose('4', null)).calls, [])
  assert.deepEqual((await choose('4', draft({ complete: false }))).calls, [])
  assert.deepEqual((await choose('4', draft({ failures: [{}] }), ['n'])).calls, [])
  assert.deepEqual((await choose('4', draft({ failures: [{}] }), ['y'])).calls, ['publish --target debug --interactive --allow-partial'])
})

test('publish to production asks first and stays interactive', async () => {
  assert.deepEqual((await choose('7', draft(), [''])).calls, [])
  assert.deepEqual((await choose('7', draft(), ['y'])).calls, ['publish --target production --from debug --interactive'])
})

test('the other items run their command, and a broken draft is never used', async () => {
  assert.deepEqual((await choose('1', null)).calls, ['check --target debug'])
  assert.deepEqual((await choose('3', draft())).calls, ['report --target debug'])
  assert.deepEqual((await choose('5', draft())).calls, [])
  assert.deepEqual((await choose('5', draft({ failures: [{}] }))).calls, ['generate --target debug --retry-failed'])
  assert.deepEqual((await choose('6', undefined)).calls, ['open'])
  assert.deepEqual((await choose('2', undefined)).calls, [])
  assert.deepEqual((await choose('9', null)).calls, [])
})

test('the first screen only offers the two tools and opens the chosen one', async () => {
  const calls = []
  const logs = []
  const answers = ['1', '', '9', 'toString', '2', '0']
  await runToolMenu({
    ask: async () => answers.shift(),
    log: line => logs.push(line),
    tools: { 1: async () => calls.push('search'), 2: async () => { calls.push('translate'); throw new Error('hỏng') } },
  })
  assert.deepEqual([calls, answers], [['search', 'translate'], []])
  assert.equal(logs.filter(line => line === 'Không có mục này.').length, 2)
  assert.ok(logs.some(line => line.includes('hỏng')))
  assert.equal(logs.some(line => /Publish|Draft/.test(line)), false)
})

test('the translate menu runs nothing until the setup is complete', async () => {
  for (const ready of [false, true]) {
    const answers = ['4', '', '0']
    const calls = []
    await runTranslateMenu({ ask: async () => answers.shift(), log: () => {}, isReady: async () => ready, run: async () => 0, openReport: async () => calls.push('report') })
    assert.deepEqual([calls, answers], [ready ? ['report'] : [], []])
  }
})

test('the translate menu can finish started templates without asking for a category', async () => {
  const answers = ['8', '', '0']
  const calls = []
  await runTranslateMenu({ ask: async () => answers.shift(), log: () => {}, run: async args => calls.push(args.join(' ')) })
  assert.deepEqual([calls, answers], [['run --all --started'], []])
})

test('setupProblems reports missing values, placeholders and a missing key file', () => {
  const env = { FIREBASE_SERVICE_ACCOUNT: './sa.json', FIREBASE_DB_URL: 'https://x', FIREBASE_STORAGE_BUCKET: 'x', GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm' }
  assert.deepEqual(setupProblems(env, () => true), [])
  assert.equal(setupProblems(env, () => false).length, 1)
  assert.equal(setupProblems({ ...env, GEMINI_API_KEY: 'your_key', FIREBASE_DB_URL: 'https://<project>.x', GEMINI_MODEL: '' }, () => true).length, 3)
})
