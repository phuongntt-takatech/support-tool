import { classifyError, QuotaExhaustedError, RequestTimeoutError } from '../gemini.js'

const ATTEMPTS = 3
const TIMEOUT_MS = 3 * 60000
const REST_MINUTES = [2, 5]

const isMissing = error => Number(error?.status) === 404 || /NOT_FOUND|"code"\s*:\s*404/.test(String(error?.message))

/** How many languages of a draft each model translated, the largest first. */
export function translatorsOf(draft) {
  const counts = {}
  for (const entry of Object.values(draft.languages)) {
    for (const model of modelsOf(entry)) counts[model] = (counts[model] ?? 0) + 1
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([model, languages]) => ({ model, languages }))
}

/** The models of the texts in one language, without texts a person corrected or that came from another poster, and without the given layers. */
export function modelsOf(entry, except = []) {
  return [...new Set(Object.entries(entry?.layers ?? {}).filter(([id, layer]) => layer.model && !layer.edited && !layer.reused && !except.includes(id)).map(([, layer]) => layer.model))]
}

/** Every model with wording in the draft, also wording taken over from another poster: none of them may review it. */
export const authorsOf = draft => [...new Set(Object.values(draft.languages).flatMap(entry => Object.values(entry.layers)).filter(layer => layer.model && !layer.edited).map(layer => layer.model))]

/**
 * Moves to the next model when one has no quota left, or for some minutes when Google is overloaded. In one run a model either translates or reviews,
 * so AI never judges its own work and the request rate of a model is not used twice.
 */
export function createModelPool({ config, geminiFactory, onEvent, log, clock = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const chains = { translate: config.models ?? [config.model], review: config.reviewModels ?? [config.reviewModel] }
  const clients = new Map()
  const stopped = new Map()
  const resting = new Map()
  let announced = 0

  function rest(model, why) {
    const { until = 0, times = 0 } = resting.get(model) ?? {}
    if (until > clock() || stopped.has(model)) return
    if (times >= REST_MINUTES.length) {
      stopped.set(model, 'busy')
      log(`  ${model}: ${why} nhiều lần liền, không dùng nữa trong lần chạy này`)
      return
    }
    resting.set(model, { until: clock() + REST_MINUTES[times] * 60000, times: times + 1 })
    log(`  ${model}: ${why}, cho nghỉ ${REST_MINUTES[times]} phút và dùng model khác nếu có`)
  }

  function clientFor(role, model) {
    if (!clients.has(model)) {
      const gemini = geminiFactory({ apiKey: config.apiKey, models: [model], rpm: config.rpm, maxAttempts: ATTEMPTS, onEvent })
      clients.set(model, {
        role,
        stats: gemini.stats,
        generateJson: async request => {
          try {
            const answer = await gemini.generateJson({ ...request, timeoutMs: TIMEOUT_MS })
            resting.delete(model)
            return answer
          } catch (error) {
            const silent = error instanceof RequestTimeoutError
            if (silent || (!(error instanceof QuotaExhaustedError) && ['transient', 'rate-limit'].includes(classifyError(error).kind))) {
              rest(model, silent ? `không trả lời sau ${TIMEOUT_MS / 60000} phút` : 'Google đang quá tải')
              throw new QuotaExhaustedError([model], error)
            }
            const missing = isMissing(error)
            if (!missing && !(error instanceof QuotaExhaustedError)) throw error
            if (!stopped.has(model)) {
              stopped.set(model, missing ? 'missing' : 'quota')
              log(`  ${model}: ${missing ? 'không có hoặc không dùng được với khoá API này' : 'hết lượt hôm nay'}`)
            }
            throw missing ? new QuotaExhaustedError([model], error) : error
          }
        },
      })
    }
    return clients.get(model)
  }

  const free = (role, model) => !stopped.has(model) && (clients.get(model)?.role ?? role) === role

  /** Returns { model, gemini } or null when no model is left for this role. The preferred models go first. Waits when all are resting. */
  async function pick(role, { prefer = [], except = [] } = {}) {
    for (;;) {
      const usable = [...prefer.filter(item => chains[role].includes(item)), ...chains[role]].filter(item => free(role, item) && !except.includes(item))
      if (!usable.length) return null
      const untilOf = item => resting.get(item)?.until ?? 0
      const model = usable.find(item => untilOf(item) <= clock())
      if (model) return { model, gemini: clientFor(role, model) }
      const until = Math.min(...usable.map(untilOf))
      if (announced < until) {
        announced = until
        log(`  Mọi model còn lượt đều đang quá tải, thử lại sau ${Math.ceil((until - clock()) / 60000)} phút`)
      }
      await sleep(until - clock())
    }
  }

  function usage(role) {
    const total = { requests: 0, input: 0, output: 0 }
    for (const client of [...clients.values()].filter(item => item.role === role)) {
      const { requests, promptTokens, outputTokens, thoughtsTokens } = client.stats()
      total.requests += requests
      total.input += promptTokens
      total.output += outputTokens + thoughtsTokens
    }
    return total
  }

  return {
    pick,
    /** Is a model left for this role? Unlike pick, it does not reserve one. */
    has: role => chains[role].some(model => free(role, model)),
    usage,
    stopped: reason => [...stopped].filter(([, why]) => !reason || why === reason).map(([model]) => model),
    stats: () => Object.fromEntries([...clients].map(([model, client]) => [model, client.stats()])),
  }
}
