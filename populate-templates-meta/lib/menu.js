// Interactive menu (menu.bat / npm start). Every item runs the matching populate.js command in a
// child process, so the menu survives errors and each run reads the current .env.

import { spawn } from 'node:child_process'
import { constants, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { loadEnvFile } from './env.js'
import { runTranslateMenu } from './translate/menu.js'

const LINE = '─'.repeat(64)
const REQUIRED_ENV = ['FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_DB_URL', 'FIREBASE_STORAGE_BUCKET', 'GEMINI_API_KEY', 'GEMINI_MODEL']

const TOOLS = [
  ['1', 'Tìm kiếm template', 'sinh tên, màu, từ khoá để người dùng tìm thấy template'],
  ['2', 'Dịch chữ trong template', 'dịch chữ trên poster ra 43 ngôn ngữ'],
]

const ITEMS = [
  ['1', 'Kiểm tra: còn template nào chưa có metadata'],
  ['2', 'Sinh metadata cho template còn thiếu (hoặc chạy tiếp phần đang dở)'],
  ['3', 'Xem báo cáo để soát'],
  ['4', 'Publish lên DEBUG'],
  ['5', 'Thử lại các template bị lỗi'],
  ['6', 'Mở thư mục kết quả (draft.json, báo cáo)'],
  ['7', 'Publish draft lên PRODUCTION (chỉ Reviewer)'],
]

export function setupProblems(env, fileExists) {
  const problems = REQUIRED_ENV
    .filter(key => !env[key] || env[key] === 'your_key' || env[key].includes('<project>'))
    .map(key => `Chưa điền ${key} trong .env`)
  const account = env.FIREBASE_SERVICE_ACCOUNT
  if (account && !fileExists(account)) problems.push(`Không thấy file service account: ${account}`)
  return problems
}

/** kind: none | broken | unfinished | ready | published */
export function draftState(draft) {
  if (draft === null) return { kind: 'none', records: 0, failures: 0 }
  if (!draft || !Array.isArray(draft.records) || !Array.isArray(draft.failures)) {
    return { kind: 'broken', records: 0, failures: 0 }
  }
  const counts = { records: draft.records.length, failures: draft.failures.length }
  if (draft.complete !== true) return { kind: 'unfinished', ...counts }
  // A draft extended with --resume after it was published holds unpublished records again.
  const publishedAt = draft.publishedTo?.debug
  const lastRun = draft.runs?.at(-1)?.startedAt ?? ''
  return publishedAt && publishedAt > lastRun
    ? { kind: 'published', ...counts, publishedAt }
    : { kind: 'ready', ...counts }
}

export function describeDraft({ kind, records, failures, publishedAt }) {
  const failed = failures ? `, ${failures} lỗi` : ''
  switch (kind) {
    case 'none': return 'chưa có → chọn 1 để kiểm tra, 2 để sinh'
    case 'broken': return 'file draft.json bị hỏng, hãy sửa lại hoặc chuyển nó đi chỗ khác'
    case 'unfinished': return `đang dở, đã có ${records} template${failed} → chọn 2 để chạy tiếp`
    case 'published': return `đã publish lên DEBUG ngày ${publishedAt.slice(0, 10)} (${records} template${failed})`
    default: return `đã sinh xong ${records} template${failed}, CHƯA publish → chọn 3 để soát, 4 để publish`
  }
}

export async function runMenuItem(choice, { state, ask, run, log, openReport, openOutput }) {
  const needsDraft = ['3', '4', '5', '7'].includes(choice)
  if (state.kind === 'broken' && choice !== '1' && choice !== '6') {
    log('File draft.json bị hỏng nên không dùng được. Chọn 6 để mở thư mục và kiểm tra file.')
    return
  }
  if (needsDraft && state.kind === 'none') {
    log('Chưa có draft nào. Chọn 2 để sinh metadata trước.')
    return
  }

  switch (choice) {
    case '1':
      await run(['check', '--target', 'debug'])
      log('\n"Templates without metadata" là số template còn thiếu. Bằng 0 là đã đủ, không cần làm gì thêm.')
      return

    case '2': {
      const args = ['generate', '--target', 'debug']
      if (state.kind === 'unfinished') {
        log(`Draft đang dở (${state.records} template): chạy tiếp, không làm lại phần đã xong.`)
        args.push('--resume')
      } else if (state.kind === 'ready') {
        log(`Draft hiện tại có ${state.records} template chưa publish. Nếu tiếp tục, phần còn thiếu sẽ được thêm vào draft này.`)
        if (!isYes(await ask('Tiếp tục? (y/N): '))) return log('Huỷ.')
        args.push('--resume')
      } else if (state.kind === 'published') {
        log('Draft cũ đã publish: cất vào output/debug/archive/ và tạo draft mới.')
        args.push('--regenerate')
      }
      const collection = await ask('Tên category cần làm (Enter = tất cả): ')
      if (collection === null) return log('Huỷ.')
      if (collection) args.push('--collection', collection)
      log('Template đã có metadata trên DEBUG sẽ được bỏ qua. Bấm Ctrl+C để dừng, phần đã làm được lưu lại.\n')
      return afterGenerate(await run(args), log)
    }

    case '3':
      await openReport(() => run(['report', '--target', 'debug']))
      return

    case '4': {
      if (state.kind === 'unfinished') return log('Draft chưa sinh xong nên chưa publish được. Chọn 2 để chạy tiếp.')
      if (state.kind === 'published' && !isYes(await ask('Draft này đã publish rồi. Publish lại? (y/N): '))) return log('Huỷ.')
      const args = ['publish', '--target', 'debug', '--interactive']
      if (state.failures) {
        log(`Draft có ${state.failures} template lỗi. Nên chọn 5 để thử lại trước.`)
        if (!isYes(await ask('Vẫn publish những template đã xong? (y/N): '))) return log('Huỷ.')
        args.push('--allow-partial')
      }
      log('Khi được hỏi, gõ đúng PUBLISH DEBUG (chữ hoa) rồi Enter. Gõ khác đi là huỷ.\n')
      await run(args)
      return
    }

    case '5':
      if (!state.failures) return log('Draft không có template lỗi.')
      return afterGenerate(await run(['generate', '--target', 'debug', '--retry-failed']), log)

    case '6':
      openOutput()
      return

    case '7':
      if (state.kind === 'unfinished') return log('Draft chưa sinh xong nên chưa publish được. Chọn 2 để chạy tiếp.')
      log(`Chỉ ${state.records} template trong draft trên máy này được đẩy lên PRODUCTION, không phải toàn bộ dữ liệu DEBUG.`)
      log('Cần ALLOW_PRODUCTION=true (xem TECHNICAL.md). Khi được hỏi, gõ đúng PUBLISH PRODUCTION.')
      if (!isYes(await ask('Tiếp tục? (y/N): '))) return log('Huỷ.')
      await run(['publish', '--target', 'production', '--from', 'debug', '--interactive'])
      return

    default:
      log('Không có mục này.')
  }
}

/** First screen: pick a tool, then only the items of that tool are shown. */
export async function runToolMenu({ ask, log, tools }) {
  for (;;) {
    log(`\n${LINE}\n  CÔNG CỤ TEMPLATE POSTER MAKER\n${LINE}\n  Bạn muốn làm gì?\n`)
    for (const [key, name, description] of TOOLS) log(`  ${key}. ${name}: ${description}`)
    log('  0. Thoát')
    const choice = await ask('\nChọn: ')
    if (choice === null || choice === '0') return
    if (!choice) continue
    if (!Object.hasOwn(tools, choice)) {
      log('Không có mục này.')
      continue
    }
    try {
      await tools[choice]()
    } catch (error) {
      log(`\nLỗi: ${error.message}`)
    }
  }
}

function isYes(answer) {
  return ['y', 'yes'].includes((answer ?? '').toLowerCase())
}

function afterGenerate(code, log) {
  if (code === 0) log('\nXong. Bước tiếp: chọn 3 để soát, rồi 4 để publish.')
  else if (code === 2) log('\nHết quota Gemini hôm nay, phần đã làm đã được lưu. Sau khoảng 15h ngày có quota mới, mở lại menu, chọn 1. Tìm kiếm template, rồi chọn 2.')
  else if (code === 130) log('\nĐã dừng. Chọn 2 để chạy tiếp.')
  else log('\nChưa xong trọn vẹn: đọc thông báo ở trên. Nếu có dòng FAILED thì chọn 5 để thử lại các template lỗi.')
}

// ---- Terminal wiring ----

/** Resolves to the trimmed answer, or null on Ctrl+C / end of input. */
function askTerminal(question) {
  return new Promise(done => {
    const terminal = createInterface({ input: process.stdin, output: process.stdout })
    terminal.once('SIGINT', () => terminal.close())
    terminal.once('close', () => done(null))
    terminal.question(question, answer => {
      done(answer.trim())
      terminal.close()
    })
  })
}

function openInWindows(path, program = 'explorer.exe') {
  if (process.platform !== 'win32') return
  spawn(program, [path], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
}

function readDraft(path) {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

export async function runMenu(projectDir) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Interactive menu requires a terminal. Double-click menu.bat or run npm start from PowerShell.')
  }
  const log = console.log
  const envPath = join(projectDir, '.env')
  const outputDir = join(projectDir, 'output', 'debug')

  if (!existsSync(envPath)) {
    await copyFile(join(projectDir, '.env.example'), envPath, constants.COPYFILE_EXCL)
    log('Đã tạo file .env từ .env.example và mở bằng Notepad. Điền xong nhớ lưu lại.')
    openInWindows(envPath, 'notepad.exe')
  }

  // Ctrl+C reaches the child too; the menu must outlive it.
  const run = (args, script = 'populate.js') => new Promise((done, fail) => {
    const ignore = () => {}
    process.on('SIGINT', ignore)
    const child = spawn(process.execPath, [join(projectDir, script), ...args], { cwd: projectDir, stdio: 'inherit' })
    child.once('error', fail)
    child.once('close', code => {
      process.off('SIGINT', ignore)
      done(code)
    })
  })

  const openReport = async makeReport => {
    const path = join(outputDir, 'report', 'report.html')
    const modified = () => (existsSync(path) ? statSync(path).mtimeMs : 0)
    const before = modified()
    await makeReport()
    if (modified() === before) return log('\nKhông tạo được báo cáo: đọc thông báo ở trên.')
    log('\nĐã mở báo cáo trên trình duyệt. Cần sửa thì chọn 6 và sửa trong draft.json; ổn rồi thì chọn 4.')
    openInWindows(path)
  }

  const openOutput = () => {
    mkdirSync(outputDir, { recursive: true })
    log(outputDir)
    openInWindows(outputDir)
  }

  // Read again on every choice: the user may have just edited .env.
  const isReady = async () => {
    const env = { ...process.env }
    await loadEnvFile(envPath, env)
    const problems = setupProblems(env, path => existsSync(resolve(projectDir, path)))
    if (!problems.length) return true
    log('Chưa cài đặt xong:')
    for (const problem of problems) log(`  - ${problem}`)
    log('Xem mục "Cài đặt" trong README.md, sửa xong thì chọn lại (không cần mở lại menu).')
    return false
  }

  const openTranslate = () => runTranslateMenu({
    isReady,
    ask: askTerminal,
    log,
    run: args => run(args, 'translate.js'),
    openReport: async makeReport => {
      if (await makeReport() !== 0) return log('\nBáo cáo có lỗi: đọc thông báo ở trên.')
      openInWindows(join(projectDir, 'output', 'translate', 'report', 'index.html'))
    },
  })

  const openSearch = async () => {
    for (;;) {
      const state = draftState(readDraft(join(outputDir, 'draft.json')))
      log(`\n${LINE}\n  TÌM KIẾM TEMPLATE\n${LINE}`)
      log('  Có template mới thì làm lần lượt 1 → 2 → 3 → 4.')
      log(`  Draft: ${describeDraft(state)}\n`)
      for (const [key, label] of ITEMS) log(`  ${key}. ${label}`)
      log('  0. Quay lại chọn công cụ')

      const choice = await askTerminal('\nChọn: ')
      if (choice === null || choice === '0') return
      if (!choice) continue
      log(LINE)
      try {
        if (choice === '6' || await isReady()) await runMenuItem(choice, { state, ask: askTerminal, run, log, openReport, openOutput })
      } catch (err) {
        log(`\nLỗi: ${err.message}`)
      }
      if (await askTerminal('\nNhấn Enter để quay lại menu...') === null) return
    }
  }

  await runToolMenu({ ask: askTerminal, log, tools: { 1: openSearch, 2: openTranslate } })
}
