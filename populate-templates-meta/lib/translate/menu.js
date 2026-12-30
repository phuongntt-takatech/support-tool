const LINE = '─'.repeat(64)

const ITEMS = [
  ['1', 'Xem còn template nào chưa dịch đủ (không gọi Gemini)'],
  ['2', 'Dịch hết phần còn thiếu (chạy lại để làm tiếp)'],
  ['3', 'Gửi lại phần lỗi hoặc còn tiếng Anh'],
  ['4', 'Tạo và mở báo cáo để soát'],
  ['5', 'Nhập bản sửa tải từ báo cáo'],
  ['6', 'Xem trước phần sẽ đẩy lên DEBUG (không ghi gì)'],
  ['7', 'Đẩy bản dịch lên DEBUG'],
  ['8', 'Chỉ dịch nốt template đang dở (không làm template mới)'],
]

async function askScope(ask) {
  const collection = await ask('Gõ tên category rồi Enter (để trống = tất cả, sẽ lâu hơn): ')
  if (collection === null) return null
  return collection ? ['--collection', collection] : ['--all']
}

export async function runTranslateItem(choice, { ask, run, log, openReport }) {
  if (choice === '4') return openReport(() => run(['report']))
  if (choice === '5') {
    const file = (await ask('Kéo file bản sửa vào đây rồi nhấn Enter: '))?.replace(/^["']|["']$/g, '')
    return file ? run(['import', file]) : log('Huỷ.')
  }
  if (choice === '8') {
    log('Tool chỉ dịch nốt các template đã bắt đầu mà còn thiếu. Bấm Ctrl+C để dừng, phần đã xong được lưu.\n')
    return run(['run', '--all', '--started'])
  }
  if (!['1', '2', '3', '6', '7'].includes(choice)) return log('Không có mục này.')

  const scope = await askScope(ask)
  if (!scope) return log('Huỷ.')
  if (choice === '1') return run(['run', ...scope, '--dry-run'])
  if (choice === '6' || choice === '7') {
    const answer = await ask('Chỉ đẩy template đã đủ cả 43 ngôn ngữ? (Enter = có, gõ n = đẩy cả template chưa đủ): ')
    if (answer === null) return log('Huỷ.')
    if (!/^n/i.test(answer)) scope.push('--complete')
  }
  if (choice === '6') return run(['publish', ...scope, '--dry-run'])
  if (choice === '7') {
    log('Bản dịch đã có trên DEBUG được giữ nguyên. Khi được hỏi, gõ đúng PUBLISH DEBUG (chữ hoa) rồi Enter.\n')
    return run(['publish', ...scope])
  }
  log('Tool làm hết phần còn thiếu, model này hết lượt thì chuyển model khác. Bấm Ctrl+C để dừng, phần đã xong được lưu.\n')
  return run(['run', ...scope, ...(choice === '3' ? ['--retry-failed'] : [])])
}

export async function runTranslateMenu(tools) {
  const { ask, log, isReady = async () => true } = tools
  for (;;) {
    log(`\n${LINE}\n  DỊCH CHỮ TRONG TEMPLATE\n${LINE}\n  Làm lần lượt 2 → 4 → 5 → 7.\n`)
    for (const [key, label] of ITEMS) log(`  ${key}. ${label}`)
    log('  0. Quay lại chọn công cụ')
    const choice = await ask('\nChọn: ')
    if (choice === null || choice === '0') return
    if (!choice) continue
    log(LINE)
    try {
      if (await isReady()) await runTranslateItem(choice, tools)
    } catch (error) {
      log(`\nLỗi: ${error.message}`)
    }
    if (await ask('\nNhấn Enter để quay lại menu...') === null) return
  }
}
