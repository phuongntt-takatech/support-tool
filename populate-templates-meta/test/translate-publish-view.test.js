import test from 'node:test'
import assert from 'node:assert/strict'
import { mergePlans } from '../lib/translate/publish.js'
import { renderPublish } from '../lib/translate/publish-view.js'

const entry = (category, zip, values) => ({ category, zip, plan: { ...mergePlans([]), ...values } })

test('the preview has one line per category and names only posters with a problem', () => {
  const text = renderPublish([
    entry('Sale', 'a.zip', { add: { 'vi/Sale/a': {} } }),
    entry('Party', 'b.zip', { same: ['vi/Party/b'] }),
    entry('Sale', 'c.zip', { held: [{ label: 'x', reason: 'chưa đủ 43 ngôn ngữ' }] }),
    entry('Sale', 'd.zip', { replace: { 'vi/Sale/d': {} }, blocked: [{ language: 'el', reason: 'sai hệ chữ' }] }),
    entry('Party', 'e.zip', { blocked: [{ language: null, reason: 'chữ gốc đã đổi' }] }),
  ])
  const rows = text.split('\n').map(line => line.trim().split(/\s{2,}/))
  assert.deepEqual([rows[2], rows[3], rows[4]], [['Party', '0', '1', '1'], ['Sale', '2', '0', '1'], ['TỔNG', '2', '1', '2']])
  assert.match(text, /3 poster cần chú ý/)
  assert.match(text, /Sale\/d\.zip\n\s+1 ngôn ngữ không đẩy, ví dụ el: sai hệ chữ/)
  assert.match(text, /Party\/e\.zip\n\s+cả template: chữ gốc đã đổi/)
  assert.doesNotMatch(text, /a\.zip|b\.zip/)
})

test('a long list of problems is cut', () => {
  const text = renderPublish(Array.from({ length: 20 }, (_, index) => entry('Sale', `${index}.zip`, { held: [{ reason: 'x' }] })))
  assert.match(text, /và 5 poster nữa/)
})
