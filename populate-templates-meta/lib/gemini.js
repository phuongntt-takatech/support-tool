import { GoogleGenAI, HarmBlockThreshold, HarmCategory } from '@google/genai'

const DEFAULT_RPM = 5
const DEFAULT_MAX_ATTEMPTS = 5
const DEFAULT_BASE_DELAY_MS = 2000
const DEFAULT_MAX_DELAY_MS = 120000
const DEFAULT_CONSECUTIVE_QUOTA_LIMIT = 8
const DEFAULT_JSON_ATTEMPTS = 2

const DAILY_QUOTA = /PerDay|per[ _]day|daily/i
const TRANSIENT_STATUSES = new Set([500, 502, 503, 504])
const TRANSIENT_TEXT = /UNAVAILABLE|overloaded|high demand|fetch failed|socket hang up|network|timed? ?out/i
const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE'])

const SAFETY_SETTINGS = [
  HarmCategory.HARM_CATEGORY_HARASSMENT,
  HarmCategory.HARM_CATEGORY_HATE_SPEECH,
  HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
  HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
].map(category => ({ category, threshold: HarmBlockThreshold.BLOCK_NONE }))

export class QuotaExhaustedError extends Error {
  constructor(models, cause) {
    super(`Daily Gemini quota reached for every configured model (${models.join(', ')}). Run again with --resume after the quota resets.`)
    this.name = 'QuotaExhaustedError'
    this.models = [...models]
    this.cause = cause
  }
}

export class RequestTimeoutError extends Error {
  constructor(model, timeoutMs) {
    super(`${model} did not answer within ${Math.round(timeoutMs / 1000)} seconds`)
    this.name = 'RequestTimeoutError'
  }
}

export class EmptyResponseError extends Error {
  constructor(finishReason, blockReason) {
    super(`Empty AI response (finishReason=${finishReason ?? 'UNKNOWN'}${blockReason ? `, blockReason=${blockReason}` : ''})`)
    this.name = 'EmptyResponseError'
    this.finishReason = finishReason
    this.blockReason = blockReason
  }
}

export function imagePart(buffer, mimeType) {
  return { inlineData: { mimeType, data: buffer.toString('base64') } }
}

export function textPart(text) {
  return { text }
}

export function parseRetryDelayMs(message) {
  const match = String(message ?? '').match(/retry(?:Delay)?[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(ms|s)\b/i)
  if (!match) return 0
  const value = Number(match[1])
  return Math.ceil(match[2].toLowerCase() === 'ms' ? value : value * 1000)
}

export function classifyError(error) {
  const message = String(error?.message ?? error ?? '')
  const status = Number(error?.status) || Number(message.match(/"code"\s*:\s*(\d{3})/)?.[1]) || 0
  const retryAfterMs = parseRetryDelayMs(message)

  if (status === 429 || /RESOURCE_EXHAUSTED/.test(message)) {
    return { kind: DAILY_QUOTA.test(message) ? 'daily-quota' : 'rate-limit', retryAfterMs }
  }
  if (TRANSIENT_STATUSES.has(status) || TRANSIENT_CODES.has(error?.code) || TRANSIENT_TEXT.test(message)) {
    return { kind: 'transient', retryAfterMs, status }
  }
  return { kind: 'permanent', retryAfterMs: 0 }
}

export class InvalidJsonError extends Error {
  constructor(message) {
    super(message)
    this.name = 'InvalidJsonError'
  }
}

export function extractJson(text) {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end < start) throw new InvalidJsonError('No JSON object in AI response')
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch (error) {
    throw new InvalidJsonError(`Invalid JSON in AI response: ${error.message}`)
  }
}

export function readGeminiConfig(env = process.env, { useFallback = true } = {}) {
  const apiKey = env.GEMINI_API_KEY?.trim()
  if (!apiKey) throw new Error('Missing env: GEMINI_API_KEY')
  const primary = env.GEMINI_MODEL?.trim()
  if (!primary) throw new Error('Missing env: GEMINI_MODEL (choose a model listed in Google AI Studio)')

  const fallbacks = useFallback
    ? (env.GEMINI_FALLBACK_MODELS ?? '').split(',').map(model => model.trim()).filter(Boolean)
    : []
  const models = [...new Set([primary, ...fallbacks])]

  return {
    apiKey,
    models,
    hasFallback: models.length > 1,
    rpm: parsePositiveNumber(env.GEMINI_RPM, DEFAULT_RPM, 'GEMINI_RPM'),
    thinkingBudget: parseThinkingBudget(env.GEMINI_THINKING_BUDGET),
  }
}

export function createGemini({
  apiKey,
  models,
  rpm = DEFAULT_RPM,
  thinkingBudget,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  baseDelayMs = DEFAULT_BASE_DELAY_MS,
  maxDelayMs = DEFAULT_MAX_DELAY_MS,
  consecutiveQuotaLimit = DEFAULT_CONSECUTIVE_QUOTA_LIMIT,
  jsonAttempts = DEFAULT_JSON_ATTEMPTS,
  clientFactory = key => new GoogleGenAI({ apiKey: key }),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  clock = Date.now,
  random = Math.random,
  onEvent = () => {},
}) {
  if (!apiKey) throw new Error('Missing Gemini API key')
  if (!Array.isArray(models) || !models.length) throw new Error('At least one Gemini model is required')
  parsePositiveNumber(rpm, undefined, 'rpm')

  const client = clientFactory(apiKey)
  const chain = [...models]
  const intervalMs = 60000 / rpm
  const stats = { requests: 0, promptTokens: 0, outputTokens: 0, thoughtsTokens: 0, byModel: {}, switches: [] }
  let index = 0
  let exhausted = null
  let nextSlot = 0
  let consecutiveQuotaErrors = 0

  async function acquire() {
    const now = clock()
    const start = Math.max(now, nextSlot)
    nextSlot = start + intervalMs
    if (start > now) await sleep(start - now)
  }

  function advance(failedModel, reason, error) {
    if (chain[index] !== failedModel) return true
    if (index + 1 >= chain.length) {
      exhausted = new QuotaExhaustedError(chain, error)
      return false
    }
    const event = { type: 'model-switch', at: new Date(clock()).toISOString(), from: failedModel, to: chain[index + 1], reason }
    index++
    stats.switches.push(event)
    onEvent(event)
    return true
  }

  function record(model, usage) {
    const prompt = usage?.promptTokenCount ?? 0
    const output = usage?.candidatesTokenCount ?? 0
    const thoughts = usage?.thoughtsTokenCount ?? 0
    stats.requests++
    stats.promptTokens += prompt
    stats.outputTokens += output
    stats.thoughtsTokens += thoughts
    const entry = stats.byModel[model] ??= { requests: 0, promptTokens: 0, outputTokens: 0, thoughtsTokens: 0 }
    entry.requests++
    entry.promptTokens += prompt
    entry.outputTokens += output
    entry.thoughtsTokens += thoughts
  }

  function backoff(attempt, retryAfterMs) {
    const exponential = baseDelayMs * 2 ** (attempt - 1)
    return Math.min(Math.max(retryAfterMs, exponential) * (1 + random() * 0.1), maxDelayMs)
  }

  async function generate({ parts, systemInstruction, maxOutputTokens, temperature, responseMimeType, timeoutMs }) {
    const config = {
      systemInstruction,
      maxOutputTokens,
      temperature,
      responseMimeType,
      safetySettings: SAFETY_SETTINGS,
      ...(thinkingBudget === undefined ? {} : { thinkingConfig: { thinkingBudget } }),
      ...(timeoutMs ? { httpOptions: { timeout: timeoutMs } } : {}),
    }
    const contents = [{ role: 'user', parts }]

    let attempt = 0
    for (;;) {
      if (exhausted) throw exhausted
      await acquire()
      const model = chain[index]
      let response
      try {
        response = await client.models.generateContent({ model, contents, config })
      } catch (error) {
        if (timeoutMs && error?.name === 'AbortError') throw new RequestTimeoutError(model, timeoutMs)
        const failure = classifyError(error)
        const quotaStreak = failure.kind === 'rate-limit' && ++consecutiveQuotaErrors >= consecutiveQuotaLimit
        if (failure.kind === 'daily-quota' || quotaStreak) {
          consecutiveQuotaErrors = 0
          if (!advance(model, quotaStreak ? 'repeated-rate-limit' : 'daily-quota', error)) throw exhausted
          continue
        }
        if (failure.kind === 'rate-limit' || failure.kind === 'transient') {
          if (++attempt >= maxAttempts) throw error
          const waitMs = backoff(attempt, failure.retryAfterMs)
          onEvent({ type: 'retry', model, reason: failure.kind, status: failure.status, waitMs, attempt, maxAttempts })
          await sleep(waitMs)
          continue
        }
        throw error
      }

      consecutiveQuotaErrors = 0
      record(model, response.usageMetadata)
      const text = response.text ?? ''
      if (!text.trim()) {
        throw new EmptyResponseError(response.candidates?.[0]?.finishReason, response.promptFeedback?.blockReason)
      }
      return { text, model, finishReason: response.candidates?.[0]?.finishReason, usage: response.usageMetadata }
    }
  }

  async function generateJson({ attempts = jsonAttempts, ...request }) {
    let lastError
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const result = await generate({ ...request, responseMimeType: 'application/json' })
        return { ...result, json: extractJson(result.text) }
      } catch (error) {
        if (!(error instanceof EmptyResponseError) && !(error instanceof InvalidJsonError)) throw error
        lastError = error
      }
    }
    throw lastError
  }

  async function validateModels() {
    const problems = []
    for (const model of chain) {
      try {
        await client.models.get({ model })
      } catch (error) {
        problems.push(`${model}: ${String(error?.message ?? error).split('\n')[0].slice(0, 200)}`)
      }
    }
    if (problems.length) throw new Error(`Gemini model check failed:\n  ${problems.join('\n  ')}`)
    return [...chain]
  }

  return {
    generate,
    generateJson,
    validateModels,
    get model() { return chain[index] },
    get models() { return [...chain] },
    stats: () => structuredClone(stats),
  }
}

function parsePositiveNumber(raw, fallback, name) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (fallback === undefined) throw new Error(`${name} must be a positive number`)
    return fallback
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`)
  return value
}

function parseThinkingBudget(raw) {
  if (raw === undefined || String(raw).trim() === '') return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value < -1) throw new Error('GEMINI_THINKING_BUDGET must be an integer of -1 or more')
  return value
}
