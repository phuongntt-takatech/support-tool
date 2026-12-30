// Plain progress lines for generate: what started, what finished, and why it is waiting.

const REASONS = {
  'rate-limit': 'chạm giới hạn yêu cầu mỗi phút',
  transient: 'máy chủ quá tải hoặc lỗi mạng',
}

export function formatDuration(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} giây`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} phút`
  return `${Math.floor(minutes / 60)} giờ ${minutes % 60} phút`
}

export function createProgress({ total, log = console.log, now = Date.now, heartbeatMs = 30000 }) {
  const startedAt = now()
  let lastLine = startedAt
  let done = 0
  let running = 0
  let timer

  function print(line) {
    lastLine = now()
    log(line)
  }

  function counts() {
    const percent = total ? Math.floor((done / total) * 100) : 100
    const left = total - done
    const eta = done && left ? `, còn khoảng ${formatDuration(((now() - startedAt) / done) * left)}` : ''
    return `${done}/${total} (${percent}%)${eta}`
  }

  return {
    begin() {
      timer = setInterval(() => this.heartbeat(), heartbeatMs)
      timer.unref()
    },
    start(plan) {
      running++
      print(`  ... đang làm ${plan.collectionTitle}/${plan.zipName}`)
    },
    finish(outcome, plan) {
      running--
      done++
      const label = { failed: 'LỖI', skipped: 'BỎ QUA' }[outcome] ?? 'XONG'
      print(`[${counts()}] ${label} ${plan.collectionTitle}/${plan.zipName}`)
    },
    heartbeat() {
      if (running && now() - lastLine >= heartbeatMs) {
        print(`  ... vẫn đang chạy: ${counts()}, đang chờ Gemini trả lời ${running} template, đã chạy ${formatDuration(now() - startedAt)}`)
      }
    },
    retry({ model, reason, waitMs, attempt, maxAttempts }) {
      print(`  ... ${model}: ${REASONS[reason] ?? reason}, thử lại sau ${formatDuration(waitMs)} (lần ${attempt}/${maxAttempts - 1})`)
    },
    end() {
      clearInterval(timer)
    },
  }
}
