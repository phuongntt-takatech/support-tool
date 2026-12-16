import test from 'node:test'
import assert from 'node:assert/strict'
import pLimit from 'p-limit'
import { QuotaExhaustedError } from '../lib/gemini.js'
import { partitionPlans } from '../lib/draft.js'
import { processPlans } from '../lib/runner.js'

const plan = (zipName, collectionKey = 'A') => ({ collectionKey, collectionTitle: collectionKey, zipName })

function newDraft() {
  return { records: [], failures: [] }
}

function fakeSaver() {
  return { touches: 0, touch() { this.touches++ } }
}

function generated(item) {
  return { kind: 'generate', collectionKey: item.collectionKey, zip: item.zipName }
}

async function run(plans, runOne, { draft = newDraft(), concurrency = 1, stop = { reason: null } } = {}) {
  const saver = fakeSaver()
  const failures = []
  const stats = await processPlans({
    plans,
    draft,
    runOne,
    limit: pLimit(concurrency),
    saver,
    stop,
    onFailure: failure => failures.push(failure),
  })
  return { stats, draft, saver, stop, failures }
}

test('records, skips and patches are counted and stored', async () => {
  const plans = [plan('1.zip'), plan('2.zip'), plan('3.zip')]
  const { stats, draft, saver } = await run(plans, async item => {
    if (item.zipName === '2.zip') return null
    return item.zipName === '3.zip' ? { ...generated(item), kind: 'patch' } : generated(item)
  })

  assert.deepEqual(stats, { generated: 1, patched: 1, skipped: 1, failed: 0, pending: 0 })
  assert.deepEqual(draft.records.map(record => record.zip), ['1.zip', '3.zip'])
  assert.equal(saver.touches, 3)
})

test('a failing template is recorded with its context and does not stop the others', async () => {
  const plans = [plan('1.zip'), plan('2.zip'), plan('3.zip')]
  const { stats, draft, failures } = await run(plans, async item => {
    if (item.zipName === '2.zip') {
      throw Object.assign(new Error('no preview.webp in zip'), {
        templateContext: { collectionKey: 'A', collectionTitle: 'Alpha', zipName: '2.zip' },
      })
    }
    return generated(item)
  })

  assert.equal(stats.failed, 1)
  assert.deepEqual(draft.failures, [{ collectionKey: 'A', collectionTitle: 'Alpha', zip: '2.zip', error: 'no preview.webp in zip' }])
  assert.deepEqual(failures, draft.failures)
  assert.deepEqual(draft.records.map(record => record.zip), ['1.zip', '3.zip'])
})

test('an error without template context is still recorded', async () => {
  const { draft } = await run([plan('1.zip')], async () => { throw new Error('unexpected') })
  assert.deepEqual(draft.failures, [{ collectionKey: '', collectionTitle: '', zip: '', error: 'unexpected' }])
})

test('hitting the daily quota stops the run: nothing after it is attempted and nothing is marked failed', async () => {
  const plans = [plan('1.zip'), plan('2.zip'), plan('3.zip'), plan('4.zip')]
  const attempted = []
  const { stats, draft, stop } = await run(plans, async item => {
    attempted.push(item.zipName)
    if (item.zipName === '2.zip') throw new QuotaExhaustedError(['m1'])
    return generated(item)
  })

  assert.deepEqual(attempted, ['1.zip', '2.zip'])
  assert.equal(stop.reason, 'quota')
  assert.deepEqual(stats, { generated: 1, patched: 0, skipped: 0, failed: 0, pending: 3 })
  assert.deepEqual(draft.records.map(record => record.zip), ['1.zip'])
  assert.deepEqual(draft.failures, [])
})

test('with several jobs in flight, jobs that finish after the quota error still keep their record', async () => {
  const plans = [plan('1.zip'), plan('2.zip'), plan('3.zip'), plan('4.zip'), plan('5.zip')]
  const { stats, draft, stop } = await run(plans, async item => {
    await new Promise(resolve => setTimeout(resolve, item.zipName === '1.zip' ? 20 : 1))
    if (item.zipName === '2.zip') throw new QuotaExhaustedError(['m1'])
    return generated(item)
  }, { concurrency: 2 })

  assert.equal(stop.reason, 'quota')
  assert.ok(draft.records.some(record => record.zip === '1.zip'))
  assert.equal(draft.failures.length, 0)
  assert.equal(stats.generated + stats.pending, plans.length)
})

test('a stop requested before the run starts leaves everything pending', async () => {
  let calls = 0
  const { stats } = await run([plan('1.zip'), plan('2.zip')], async () => { calls++; return null }, {
    stop: { reason: 'interrupt' },
  })
  assert.equal(calls, 0)
  assert.equal(stats.pending, 2)
})

test('resuming after an interruption only runs what is not in the draft yet', async () => {
  const plans = [plan('1.zip'), plan('2.zip'), plan('3.zip'), plan('4.zip')]
  const firstRunCalls = []
  const first = await run(plans, async item => {
    firstRunCalls.push(item.zipName)
    if (item.zipName === '3.zip') throw new QuotaExhaustedError(['m1'])
    return generated(item)
  })
  assert.deepEqual(first.draft.records.map(record => record.zip), ['1.zip', '2.zip'])

  const { toRun, resumed } = partitionPlans(plans, first.draft)
  assert.equal(resumed, 2)

  const secondRunCalls = []
  const second = await run(toRun, async item => {
    secondRunCalls.push(item.zipName)
    return generated(item)
  }, { draft: first.draft })

  assert.deepEqual(secondRunCalls, ['3.zip', '4.zip'])
  assert.deepEqual(second.draft.records.map(record => record.zip), ['1.zip', '2.zip', '3.zip', '4.zip'])
  assert.deepEqual(second.stop, { reason: null })
})

test('retry-failed after a run with failures only redoes the failed templates', async () => {
  const plans = [plan('1.zip'), plan('2.zip'), plan('3.zip')]
  const first = await run(plans, async item => {
    if (item.zipName === '2.zip') throw Object.assign(new Error('flaky'), { templateContext: { collectionKey: 'A', collectionTitle: 'A', zipName: '2.zip' } })
    return generated(item)
  })
  assert.equal(first.draft.failures.length, 1)

  const partition = partitionPlans(plans, first.draft, { retryFailed: true })
  first.draft.failures = partition.failures
  const calls = []
  const second = await run(partition.toRun, async item => { calls.push(item.zipName); return generated(item) }, { draft: first.draft })

  assert.deepEqual(calls, ['2.zip'])
  assert.deepEqual(second.draft.failures, [])
  assert.equal(second.draft.records.length, 3)
})

test('progress is reported once per finished template with a running count', async () => {
  const events = []
  const plans = [plan('1.zip'), plan('2.zip'), plan('3.zip'), plan('4.zip')]
  const stop = { reason: null }
  await processPlans({
    plans,
    draft: newDraft(),
    runOne: async item => {
      if (item.zipName === '2.zip') return null
      if (item.zipName === '3.zip') throw new Error('boom')
      return item.zipName === '4.zip' ? { ...generated(item), kind: 'patch' } : generated(item)
    },
    limit: pLimit(1),
    saver: fakeSaver(),
    stop,
    onProgress: ({ done, total, outcome, plan: item }) => events.push(`${done}/${total} ${outcome} ${item.zipName}`),
  })
  assert.deepEqual(events, ['1/4 generated 1.zip', '2/4 skipped 2.zip', '3/4 failed 3.zip', '4/4 patched 4.zip'])
})

test('templates left pending by a quota stop are not reported as progress', async () => {
  const events = []
  await processPlans({
    plans: [plan('1.zip'), plan('2.zip'), plan('3.zip')],
    draft: newDraft(),
    runOne: async item => {
      if (item.zipName === '2.zip') throw new QuotaExhaustedError(['m1'])
      return generated(item)
    },
    limit: pLimit(1),
    saver: fakeSaver(),
    stop: { reason: null },
    onProgress: ({ done, outcome }) => events.push(`${done} ${outcome}`),
  })
  assert.deepEqual(events, ['1 generated'])
})
