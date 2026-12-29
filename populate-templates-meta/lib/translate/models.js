import { QuotaExhaustedError } from '../gemini.js'

const isMissing = error => Number(error?.status) === 404 || /NOT_FOUND|"code"\s*:\s*404/.test(String(error?.message))

/** How many languages of a draft each model translated, the largest first. */
export function translatorsOf(draft) {
  const counts = {}
  for (const entry of Object.values(draft.languages)) {
    for (const model of modelsOf(entry)) counts[model] = (counts[model] ?? 0) + 1
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([model, languages]) => ({ model, languages }))
}

/** The models of the texts in one language, without texts a person corrected and without the given layers. */
export function modelsOf(entry, except = []) {
  return [...new Set(Object.entries(entry?.layers ?? {}).filter(([id, layer]) => layer.model && !layer.edited && !except.includes(id)).map(([, layer]) => layer.model))]
}

/**
 * Moves to the next model when one has no quota left. In one run a model either translates or reviews,
 * so AI never judges its own work and the request rate of a model is not used twice.
 */
export function createModelPool({ config, geminiFactory, onEvent, log }) {
  const chains = { translate: config.models ?? [config.model], review: config.reviewModels ?? [config.reviewModel] }
  const clients = new Map()
  const stopped = new Map()

  function clientFor(role, model) {
    if (!clients.has(model)) {
      const gemini = geminiFactory({ apiKey: config.apiKey, models: [model], rpm: config.rpm, onEvent })
      clients.set(model, {
        role,
        stats: gemini.stats,
        generateJson: async request => {
          try {
            return await gemini.generateJson(request)
          } catch (error) {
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

  /** Returns { model, gemini } or null when no model is left for this role. The preferred models go first. */
  function pick(role, { prefer = [], except = [] } = {}) {
    const model = [...prefer.filter(item => chains[role].includes(item)), ...chains[role]].find(item => free(role, item) && !except.includes(item))
    return model ? { model, gemini: clientFor(role, model) } : null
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
