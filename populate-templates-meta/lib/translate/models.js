import { classifyError, EmptyResponseError, InvalidJsonError, QuotaExhaustedError, RequestTimeoutError } from '../gemini.js'
import { isLite } from './config.js'

// A strong model has about 20 requests a day and a failed one seems to count too, so it is never asked again at once.
const STRONG = { attempts: 1, rests: [5, 10, 20, 40], atOnce: 2 }
const LITE = { attempts: 3, rests: [2, 5], atOnce: Infinity }
// Google allows lite models 15 requests a minute, the strong ones 5.
const LITE_RPM = 12
const TIMEOUT_MS = 3 * 60000
const RATE_REST_MS = 60000

/** Unknown to Google, or not open to this key, for example because the model is no longer free. */
const isMissing = error => [403, 404].includes(Number(error?.status)) || /NOT_FOUND|PERMISSION_DENIED|FAILED_PRECONDITION|"code"\s*:\s*40[34]/.test(String(error?.message))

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
  const failures = {}
  const pending = new Map()
  let announced = 0
  const limitsOf = model => (isLite(model) ? LITE : STRONG)
  const countFailure = model => { failures[model] = (failures[model] ?? 0) + 1 }
  const isResting = model => (resting.get(model)?.until ?? 0) > clock()

  function rest(model, why) {
    const { times = 0 } = resting.get(model) ?? {}
    const { rests } = limitsOf(model)
    if (isResting(model) || stopped.has(model)) return
    if (times >= rests.length) {
      stopped.set(model, 'busy')
      log(`  ${model}: ${why} nhiều lần liền, không dùng nữa trong lần chạy này`)
      return
    }
    resting.set(model, { until: clock() + rests[times] * 60000, times: times + 1 })
    log(`  ${model}: ${why}, cho nghỉ ${rests[times]} phút và dùng model khác nếu có`)
  }

  /**
   * Lets few requests of a strong model run side by side, and only one until the model has answered:
   * when Google is overloaded, one request finds out instead of all of them.
   */
  function createGate(model) {
    const { atOnce } = limitsOf(model)
    let running = 0
    let answers = atOnce === Infinity
    let waiting = []
    return async send => {
      while (running >= (answers ? atOnce : 1)) await new Promise(resolve => waiting.push(resolve))
      if (atOnce !== Infinity && (stopped.has(model) || isResting(model))) throw new QuotaExhaustedError([model])
      running++
      try {
        const answer = await send()
        answers = true
        return answer
      } catch (error) {
        if (!(error instanceof EmptyResponseError) && !(error instanceof InvalidJsonError)) answers = atOnce === Infinity
        throw error
      } finally {
        running--
        const woken = waiting
        waiting = []
        for (const resolve of woken) resolve()
      }
    }
  }

  function clientFor(role, model) {
    if (!clients.has(model)) {
      const gemini = geminiFactory({
        apiKey: config.apiKey,
        models: [model], rpm: isLite(model) ? Math.max(config.rpm, LITE_RPM) : config.rpm, maxAttempts: limitsOf(model).attempts,
        onEvent: event => {
          if (event.type === 'retry') countFailure(model)
          onEvent(event)
        },
      })
      const gate = createGate(model)
      clients.set(model, {
        role,
        stats: gemini.stats,
        generateJson: async request => {
          pending.set(model, (pending.get(model) ?? 0) + 1)
          try {
            return await gate(() => ask(request))
          } finally {
            pending.set(model, pending.get(model) - 1)
          }
        },
      })

      async function ask(request) {
        try {
          const answer = await gemini.generateJson({ ...request, timeoutMs: TIMEOUT_MS })
          resting.delete(model)
          return answer
        } catch (error) {
          const silent = error instanceof RequestTimeoutError
          const kind = error instanceof QuotaExhaustedError ? null : classifyError(error).kind
          if (silent || kind === 'transient') {
            countFailure(model)
            rest(model, silent ? `không trả lời sau ${TIMEOUT_MS / 60000} phút` : 'Google đang quá tải')
            throw new QuotaExhaustedError([model], error)
          }
          if (kind === 'rate-limit') {
            if (!isResting(model)) resting.set(model, { ...resting.get(model), until: clock() + RATE_REST_MS })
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
      }
    }
    return clients.get(model)
  }

  const free = (role, model) => !stopped.has(model) && (clients.get(model)?.role ?? role) === role

  /** Returns { model, gemini } or null when no model is left for this role. The preferred models go first, then for translations the one with the least to do. Waits when all are resting. */
  async function pick(role, { prefer = [], except = [] } = {}) {
    for (;;) {
      const others = role === 'translate' ? [...chains[role]].sort((a, b) => (pending.get(a) ?? 0) - (pending.get(b) ?? 0)) : chains[role]
      const usable = [...prefer.filter(item => chains[role].includes(item)), ...others].filter(item => free(role, item) && !except.includes(item))
      if (!usable.length) return null
      const untilOf = item => resting.get(item)?.until ?? 0
      const model = usable.find(item => untilOf(item) <= clock())
      if (model) return { model, gemini: clientFor(role, model) }
      const until = Math.min(...usable.map(untilOf))
      if (announced < until) {
        announced = until
        log(`  Mọi model còn lượt đều đang quá tải, thử lại sau ${Math.ceil((until - clock()) / 60000)} phút. Cứ để cửa sổ mở`)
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
    failures: () => ({ ...failures }),
    stats: () => Object.fromEntries([...clients].map(([model, client]) => [model, client.stats()])),
  }
}
