import test from 'node:test'
import assert from 'node:assert/strict'
import { configDifferences, createDraftSaver, describeConfig, partitionPlans, recordKey } from '../lib/draft.js'

const plan = (collectionKey, zipName) => ({ collectionKey, zipName })
const record = (collectionKey, zip) => ({ kind: 'generate', collectionKey, zip })
const failure = (collectionKey, zip) => ({ collectionKey, collectionTitle: collectionKey, zip, error: 'boom' })

test('recordKey joins category key and zip name', () => {
  assert.equal(recordKey('Wedding', 'a.zip'), 'Wedding/a.zip')
})

test('resuming skips templates that already have a record or a failure', () => {
  const plans = [plan('A', '1.zip'), plan('A', '2.zip'), plan('B', '3.zip'), plan('B', '4.zip')]
  const draft = { records: [record('A', '1.zip')], failures: [failure('B', '3.zip')] }
  const result = partitionPlans(plans, draft)

  assert.deepEqual(result.toRun.map(item => item.zipName), ['2.zip', '4.zip'])
  assert.equal(result.resumed, 1)
  assert.equal(result.retried, 0)
  assert.deepEqual(result.failures, [failure('B', '3.zip')])
})

test('retry-failed runs earlier failures again and drops them from the failure list', () => {
  const plans = [plan('A', '1.zip'), plan('B', '3.zip')]
  const draft = { records: [record('A', '1.zip')], failures: [failure('B', '3.zip')] }
  const result = partitionPlans(plans, draft, { retryFailed: true })

  assert.deepEqual(result.toRun.map(item => item.zipName), ['3.zip'])
  assert.equal(result.retried, 1)
  assert.deepEqual(result.failures, [])
})

test('failures and records of templates outside the current plan are left alone', () => {
  const plans = [plan('A', '1.zip')]
  const draft = { records: [record('Z', '9.zip')], failures: [failure('Z', '8.zip')] }
  const result = partitionPlans(plans, draft, { retryFailed: true })

  assert.deepEqual(result.toRun.map(item => item.zipName), ['1.zip'])
  assert.deepEqual(result.failures, [failure('Z', '8.zip')])
})

test('an empty draft runs everything', () => {
  const plans = [plan('A', '1.zip'), plan('A', '2.zip')]
  const result = partitionPlans(plans, { records: [], failures: [] })
  assert.equal(result.toRun.length, 2)
  assert.equal(result.resumed, 0)
})

const CURRENT = { languages: ['es', 'vi'], models: ['m1', 'm2'], schemaVersion: 1, promptVersion: '1' }

test('describeConfig keeps the primary model, not the fallback chain', () => {
  assert.deepEqual(describeConfig(CURRENT), { languages: ['es', 'vi'], primaryModel: 'm1', schemaVersion: 1, promptVersion: '1' })
})

test('configDifferences lists every change that makes drafts inconsistent', () => {
  const previous = describeConfig(CURRENT)
  assert.deepEqual(configDifferences(previous, describeConfig(CURRENT)), [])
  assert.deepEqual(configDifferences(undefined, describeConfig(CURRENT)), [])
  assert.deepEqual(configDifferences(previous, describeConfig({ ...CURRENT, models: ['m1', 'other'] })), [])

  const changed = describeConfig({ languages: ['es', 'ja'], models: ['m9'], schemaVersion: 2, promptVersion: '3' })
  assert.deepEqual(configDifferences(previous, changed), [
    'model m1 -> m9',
    'languages +ja -vi',
    'schema version 1 -> 2',
    'prompt version 1 -> 3',
  ])
})

function fakeClock() {
  let now = 1000
  return { now: () => now, advance: ms => { now += ms } }
}

test('the saver writes at most once per interval while jobs finish', async () => {
  const clock = fakeClock()
  let writes = 0
  const saver = createDraftSaver({ write: async () => { writes++ }, intervalMs: 5000, now: clock.now })

  saver.touch()
  saver.touch()
  assert.equal(writes, 0)
  clock.advance(5000)
  saver.touch()
  saver.touch()
  await saver.flush()
  assert.equal(writes, 2)
  clock.advance(4999)
  saver.touch()
  assert.equal(writes, 2)
})

test('flush always writes and writes never overlap', async () => {
  const clock = fakeClock()
  let running = 0
  let overlapped = false
  let writes = 0
  const saver = createDraftSaver({
    write: async () => {
      running++
      if (running > 1) overlapped = true
      await new Promise(resolve => setTimeout(resolve, 5))
      running--
      writes++
    },
    now: clock.now,
  })
  await Promise.all([saver.flush(), saver.flush(), saver.flush()])
  assert.equal(writes, 3)
  assert.equal(overlapped, false)
})

test('a failed write surfaces on flush and does not block later writes', async () => {
  const clock = fakeClock()
  let attempt = 0
  const saver = createDraftSaver({
    write: async () => {
      attempt++
      if (attempt === 1) throw new Error('disk full')
    },
    now: clock.now,
  })
  await assert.rejects(saver.flush(), /disk full/)
  await saver.flush()
  assert.equal(attempt, 2)
})
