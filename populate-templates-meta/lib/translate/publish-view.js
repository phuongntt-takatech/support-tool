const MOST_POSTERS = 15
const MOST_REASON = 110

const sizeOf = object => Object.keys(object).length
const writes = plan => sizeOf(plan.add) + sizeOf(plan.replace)
const shorten = text => (text.length > MOST_REASON ? `${text.slice(0, MOST_REASON - 1)}…` : text)

function table(head, rows) {
  const widths = head.map((title, column) => Math.max(title.length, ...rows.map(row => String(row[column]).length)))
  const line = row => `  ${row.map((cell, column) => (column ? String(cell).padStart(widths[column]) : String(cell).padEnd(widths[column]))).join('   ')}`
  return [line(head), `  ${'-'.repeat(widths.reduce((sum, width) => sum + width + 3, -3))}`, ...rows.map(line)]
}

function problemOf({ held, blocked }) {
  if (held.length) return held[0].reason ?? held[0]
  if (!blocked.length) return null
  const [first] = blocked
  return first.language ? `${blocked.length} ngôn ngữ không đẩy, ví dụ ${first.language}: ${first.reason}` : `cả template: ${first.reason}`
}

/** entries: [{ category, zip, plan }]. One line per category, and only the posters that need attention by name. */
export function renderPublish(entries) {
  const groups = new Map()
  for (const { category, plan } of entries) {
    const row = groups.get(category) ?? { push: 0, there: 0, left: 0 }
    if (writes(plan)) row.push++
    else if (plan.held.length || plan.blocked.length) row.left++
    else row.there++
    groups.set(category, row)
  }
  const counts = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([category, row]) => [category, row.push, row.there, row.left])
  const total = ['TỔNG', ...[1, 2, 3].map(column => counts.reduce((sum, row) => sum + row[column], 0))]
  const problems = entries.map(({ category, zip, plan }) => [`${category}/${zip}`, problemOf(plan)]).filter(([, problem]) => problem)
    .sort(([a], [b]) => a.localeCompare(b))
  return [
    ...table(['Category', 'Sẽ đẩy', 'Đã có sẵn', 'Để lại'], [...counts, total]),
    ...(problems.length ? ['', `${problems.length} poster cần chú ý:`, ...problems.slice(0, MOST_POSTERS).map(([label, problem]) => `  ${label}\n      ${shorten(problem)}`)] : []),
    ...(problems.length > MOST_POSTERS ? [`  ... và ${problems.length - MOST_POSTERS} poster nữa, xem trong file danh sách`] : []),
  ].join('\n')
}
