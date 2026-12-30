import test from 'node:test'
import assert from 'node:assert/strict'
import { isUpToDate } from '../lib/generate.js'
import { createProgress, formatDuration } from '../lib/progress.js'

const plan = zipName => ({ collectionTitle: 'Sale', zipName })

function setup(total) {
  const lines = []
  let time = 0
  const progress = createProgress({ total, log: line => lines.push(line), now: () => time, heartbeatMs: 30000 })
  return { progress, lines, tick: ms => { time += ms } }
}

test('formatDuration uses seconds, minutes and hours', () => {
  assert.equal(formatDuration(0), '1 giây')
  assert.equal(formatDuration(45000), '45 giây')
  assert.equal(formatDuration(120000), '2 phút')
  assert.equal(formatDuration(3900000), '1 giờ 5 phút')
})

test('progress shows the count, percentage and remaining time', () => {
  const { progress, lines, tick } = setup(4)
  progress.start(plan('1.zip'))
  tick(60000)
  progress.finish('generated', plan('1.zip'))
  assert.match(lines[0], /đang làm Sale\/1\.zip/)
  assert.equal(lines[1], '[1/4 (25%), còn khoảng 3 phút] XONG Sale/1.zip')
  progress.start(plan('2.zip'))
  progress.finish('failed', plan('2.zip'))
  assert.match(lines.at(-1), /^\[2\/4 \(50%\).*LỖI/)
})

test('the heartbeat speaks only when work is running and nothing was printed lately', () => {
  const { progress, lines, tick } = setup(1)
  progress.heartbeat()
  progress.start(plan('1.zip'))
  tick(10000)
  progress.heartbeat()
  assert.equal(lines.length, 1)
  tick(20000)
  progress.heartbeat()
  assert.match(lines[1], /vẫn đang chạy: 0\/1 \(0%\)/)
  progress.finish('generated', plan('1.zip'))
  tick(60000)
  progress.heartbeat()
  assert.equal(lines.length, 3)
})

test('a retry says why and how long it waits', () => {
  const { progress, lines } = setup(1)
  progress.retry({ model: 'm', reason: 'rate-limit', waitMs: 20000, attempt: 1, maxAttempts: 5 })
  assert.match(lines[0], /m: chạm giới hạn yêu cầu mỗi phút, thử lại sau 20 giây \(lần 1\/4\)/)
})

test('isUpToDate needs the base record and every requested language', () => {
  const base = { collectionKey: 'Sale', languages: ['vi', 'ja'], baseEntry: { encodedKey: 'a_zip' } }
  const both = { vi: { Sale: { a_zip: {} } }, ja: { Sale: { a_zip: {} } } }
  assert.equal(isUpToDate({ ...base, translationsTree: both }), true)
  assert.equal(isUpToDate({ ...base, translationsTree: both, force: true }), false)
  assert.equal(isUpToDate({ ...base, translationsTree: { vi: both.vi } }), false)
  assert.equal(isUpToDate({ ...base, translationsTree: both, baseEntry: null }), false)
})
