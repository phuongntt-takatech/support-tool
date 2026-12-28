import { KEEP_REASONS } from './classify.js'

const LABELS = { datetime: 'ngày giờ', contact: 'có liên hệ', spaced: 'giãn cách', vertical: 'xếp dọc' }
const FLAGS = { 'single-letter': 'một chữ cái', ordinal: 'đuôi số thứ tự', 'mixed-lorem': 'lẫn Lorem ipsum' }

function csvCell(value) {
  const text = String(value ?? '')
  const safe = /^[=+\-@\t]/.test(text) ? `'${text}` : text
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function renderListCsv(templates) {
  const rows = [['Category', 'Template', 'Layer', 'Quyết định', 'Lý do giữ', 'Nhãn', 'Phần phải giữ', 'Cần xem lại', 'Số dòng', 'Font', 'Chữ gốc']]
  for (const { category, zip, layers } of templates) {
    for (const layer of layers) {
      rows.push([
        category,
        zip,
        layer.id,
        layer.action === 'keep' ? 'Giữ nguyên' : 'Dịch',
        KEEP_REASONS[layer.reason] ?? '',
        layer.labels.map(label => LABELS[label]).join(', '),
        layer.protectedParts.join(' | '),
        layer.flags.map(flag => FLAGS[flag]).join(', '),
        layer.lines,
        layer.fontName,
        layer.text,
      ])
    }
  }
  return `\uFEFF${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

function count(items) {
  const totals = new Map()
  for (const item of items) totals.set(item, (totals.get(item) ?? 0) + 1)
  return [...totals].sort((a, b) => b[1] - a[1])
}

const oneLine = text => text.trim().replace(/\s*\n\s*/g, ' / ').replace(/\s+/g, ' ')
const shorten = text => text.length > 90 ? `${text.slice(0, 89)}…` : text

export function renderListConsole(templates) {
  const layers = templates.flatMap(template => template.layers)
  const keep = layers.filter(layer => layer.action === 'keep')
  const translate = layers.filter(layer => layer.action === 'translate')
  const lines = [`Dịch: ${translate.length} layer. Giữ nguyên: ${keep.length} layer.`, '', 'CHỮ SẼ DỊCH']
  for (const [text, total] of count(translate.map(layer => shorten(oneLine(layer.text))))) lines.push(`  ${total}x  ${text}`)
  lines.push('', 'CHỮ GIỮ NGUYÊN')
  for (const [reason, total] of count(keep.map(layer => layer.reason))) {
    lines.push(`  ${KEEP_REASONS[reason]} (${total})`)
    for (const [text, times] of count(keep.filter(layer => layer.reason === reason).map(layer => shorten(oneLine(layer.text))))) {
      lines.push(`    ${times}x  ${text || '(rỗng)'}`)
    }
  }
  return lines.join('\n')
}
