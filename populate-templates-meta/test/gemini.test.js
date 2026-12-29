import test from 'node:test'
import assert from 'node:assert/strict'
import {
  EmptyResponseError,
  InvalidJsonError,
  QuotaExhaustedError,
  classifyError,
  createGemini,
  extractJson,
  imagePart,
  parseRetryDelayMs,
  readGeminiConfig,
  textPart,
} from '../lib/gemini.js'

const DAILY = 'RESOURCE_EXHAUSTED: quotaId GenerateRequestsPerDayPerProjectPerModel-FreeTier exceeded'
const PER_MINUTE = 'RESOURCE_EXHAUSTED: quotaId GenerateRequestsPerMinutePerProjectPerModel-FreeTier. Please retry in 10s.'

function apiError(status, message) {
  return Object.assign(new Error(message), { status })
}

function reply(text, usage = { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 1 }) {
  return { text, candidates: [{ finishReason: 'STOP' }], usageMetadata: usage }
}

function setup({ models = ['a'], handler, get = async () => ({}), ...options }) {
  let now = 1_700_000_000_000
  const delays = []
  const calls = []
  const events = []
  const gemini = createGemini({
    apiKey: 'key',
    models,
    rpm: 6000,
    random: () => 0,
    clock: () => now,
    sleep: async ms => { delays.push(ms); now += ms },
    onEvent: event => events.push(event),
    clientFactory: () => ({
      models: {
        generateContent: async params => {
          calls.push({ ...params, at: now })
          return handler(params, calls.length)
        },
        get: ({ model }) => get(model),
      },
    }),
    ...options,
  })
  return { gemini, calls, delays, events }
}

const REQUEST = { parts: [textPart('hi')], systemInstruction: 'sys', maxOutputTokens: 100, temperature: 0.2 }

test('parseRetryDelayMs reads the delay formats Google uses', () => {
  assert.equal(parseRetryDelayMs('Please retry in 29.5s.'), 29500)
  assert.equal(parseRetryDelayMs('{"retryDelay":"29s"}'), 29000)
  assert.equal(parseRetryDelayMs('retry in 500ms'), 500)
  assert.equal(parseRetryDelayMs('no hint here'), 0)
  assert.equal(parseRetryDelayMs(undefined), 0)
})

test('classifyError separates daily quota, per-minute limits, transient and permanent failures', () => {
  assert.equal(classifyError(apiError(429, DAILY)).kind, 'daily-quota')
  assert.deepEqual(classifyError(apiError(429, PER_MINUTE)), { kind: 'rate-limit', retryAfterMs: 10000 })
  assert.equal(classifyError(apiError(429, 'too many requests')).kind, 'rate-limit')
  assert.equal(classifyError(new Error(`{"error":{"code":429,"message":"${DAILY}"}}`)).kind, 'daily-quota')
  for (const status of [500, 502, 503, 504]) assert.equal(classifyError(apiError(status, 'x')).kind, 'transient')
  assert.equal(classifyError(new TypeError('fetch failed')).kind, 'transient')
  assert.equal(classifyError(Object.assign(new Error('x'), { code: 'ECONNRESET' })).kind, 'transient')
  for (const status of [400, 401, 403, 404]) assert.equal(classifyError(apiError(status, 'x')).kind, 'permanent')
})

test('extractJson finds the object in fenced text and rejects anything else', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 })
  assert.throws(() => extractJson('no object'), InvalidJsonError)
  assert.throws(() => extractJson('{broken'), InvalidJsonError)
})

test('image and text parts follow the SDK shape', () => {
  assert.deepEqual(imagePart(Buffer.from('abc'), 'image/webp'), { inlineData: { mimeType: 'image/webp', data: 'YWJj' } })
  assert.deepEqual(textPart('x'), { text: 'x' })
})

test('generate sends the request configuration and returns text, model and usage', async () => {
  const { gemini, calls } = setup({ handler: () => reply('hello') })
  const result = await gemini.generate({ ...REQUEST, responseMimeType: 'application/json' })

  assert.equal(result.text, 'hello')
  assert.equal(result.model, 'a')
  assert.equal(result.finishReason, 'STOP')
  assert.equal(calls[0].model, 'a')
  assert.deepEqual(calls[0].contents, [{ role: 'user', parts: [{ text: 'hi' }] }])
  assert.equal(calls[0].config.systemInstruction, 'sys')
  assert.equal(calls[0].config.maxOutputTokens, 100)
  assert.equal(calls[0].config.temperature, 0.2)
  assert.equal(calls[0].config.responseMimeType, 'application/json')
  assert.equal(calls[0].config.safetySettings.length, 4)
  assert.ok(calls[0].config.safetySettings.every(setting => setting.threshold === 'BLOCK_NONE'))
  assert.equal('thinkingConfig' in calls[0].config, false)
})

test('thinkingBudget is only sent when configured', async () => {
  const { gemini, calls } = setup({ handler: () => reply('x'), thinkingBudget: 0 })
  await gemini.generate(REQUEST)
  assert.deepEqual(calls[0].config.thinkingConfig, { thinkingBudget: 0 })
})

test('transient errors are retried with doubling delays', async () => {
  const { gemini, calls, delays } = setup({
    handler: (_, n) => {
      if (n <= 2) throw apiError(503, 'overloaded')
      return reply('ok')
    },
  })
  assert.equal((await gemini.generate(REQUEST)).text, 'ok')
  assert.equal(calls.length, 3)
  assert.deepEqual(delays, [2000, 4000])
})

test('a per-minute limit waits for the delay the server asks for', async () => {
  const { gemini, delays } = setup({
    handler: (_, n) => {
      if (n === 1) throw apiError(429, PER_MINUTE)
      return reply('ok')
    },
  })
  await gemini.generate(REQUEST)
  assert.deepEqual(delays, [10000])
})

test('retrying stops after maxAttempts and surfaces the last error', async () => {
  const { gemini, calls, delays } = setup({ handler: () => { throw apiError(503, 'overloaded') } })
  await assert.rejects(gemini.generate(REQUEST), /overloaded/)
  assert.equal(calls.length, 5)
  assert.deepEqual(delays, [2000, 4000, 8000, 16000])
})

test('permanent errors are not retried', async () => {
  const { gemini, calls, delays } = setup({ handler: () => { throw apiError(400, 'bad request') } })
  await assert.rejects(gemini.generate(REQUEST), /bad request/)
  assert.equal(calls.length, 1)
  assert.deepEqual(delays, [])
})

test('delays never exceed maxDelayMs', async () => {
  const { gemini, delays } = setup({
    maxDelayMs: 5000,
    handler: (_, n) => {
      if (n === 1) throw apiError(429, 'retry in 90s')
      return reply('ok')
    },
  })
  await gemini.generate(REQUEST)
  assert.deepEqual(delays, [5000])
})

test('hitting the daily quota moves to the fallback model without using an attempt', async () => {
  const { gemini, calls, events } = setup({
    models: ['a', 'b'],
    maxAttempts: 1,
    handler: params => {
      if (params.model === 'a') throw apiError(429, DAILY)
      return reply('from b')
    },
  })
  const first = await gemini.generate(REQUEST)
  const second = await gemini.generate(REQUEST)

  assert.equal(first.model, 'b')
  assert.equal(second.model, 'b')
  assert.deepEqual(calls.map(call => call.model), ['a', 'b', 'b'])
  assert.equal(gemini.model, 'b')
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'model-switch')
  assert.equal(events[0].from, 'a')
  assert.equal(events[0].to, 'b')
  assert.equal(events[0].reason, 'daily-quota')
  assert.deepEqual(gemini.stats().switches, events)
})

test('concurrent requests hitting the same exhausted model switch only once', async () => {
  const { gemini, events } = setup({
    models: ['a', 'b'],
    handler: params => {
      if (params.model === 'a') throw apiError(429, DAILY)
      return reply('ok')
    },
  })
  const results = await Promise.all([gemini.generate(REQUEST), gemini.generate(REQUEST), gemini.generate(REQUEST)])
  assert.ok(results.every(result => result.model === 'b'))
  assert.equal(events.length, 1)
})

test('with no fallback the daily quota stops the run and later calls fail fast', async () => {
  const { gemini, calls } = setup({ handler: () => { throw apiError(429, DAILY) } })
  await assert.rejects(gemini.generate(REQUEST), QuotaExhaustedError)
  await assert.rejects(gemini.generate(REQUEST), /Daily Gemini quota reached.*a.*--resume/)
  assert.equal(calls.length, 1)
})

test('exhausting every model in the chain reports all of them', async () => {
  const { gemini } = setup({ models: ['a', 'b'], handler: () => { throw apiError(429, DAILY) } })
  await assert.rejects(gemini.generate(REQUEST), error => {
    assert.ok(error instanceof QuotaExhaustedError)
    assert.deepEqual(error.models, ['a', 'b'])
    return true
  })
})

test('repeated unlabeled rate limits are treated as a daily quota', async () => {
  const { gemini, events } = setup({
    models: ['a', 'b'],
    consecutiveQuotaLimit: 3,
    maxAttempts: 10,
    handler: params => {
      if (params.model === 'a') throw apiError(429, 'too many requests')
      return reply('ok')
    },
  })
  const result = await gemini.generate(REQUEST)
  assert.equal(result.model, 'b')
  assert.deepEqual(events.map(event => event.type), ['retry', 'retry', 'model-switch'])
  assert.equal(events.at(-1).reason, 'repeated-rate-limit')
})

test('a successful call resets the repeated rate limit streak', async () => {
  let call = 0
  const { gemini, events } = setup({
    models: ['a', 'b'],
    consecutiveQuotaLimit: 3,
    handler: () => {
      call++
      if (call === 1 || call === 2 || call === 4 || call === 5) throw apiError(429, 'too many requests')
      return reply('ok')
    },
  })
  await gemini.generate(REQUEST)
  await gemini.generate(REQUEST)
  assert.equal(events.filter(event => event.type === 'model-switch').length, 0)
  assert.equal(events[0].reason, 'rate-limit')
  assert.ok(events[0].waitMs > 0)
})

test('requests are spaced by the configured requests per minute', async () => {
  const starts = []
  const gemini = createGemini({
    apiKey: 'key',
    models: ['a'],
    rpm: 300,
    clientFactory: () => ({
      models: {
        generateContent: async () => {
          starts.push(Date.now())
          return reply('ok')
        },
      },
    }),
  })
  await Promise.all([gemini.generate(REQUEST), gemini.generate(REQUEST), gemini.generate(REQUEST)])
  assert.ok(starts[1] - starts[0] >= 150, `gap ${starts[1] - starts[0]}ms`)
  assert.ok(starts[2] - starts[1] >= 150, `gap ${starts[2] - starts[1]}ms`)
})

test('an empty response raises EmptyResponseError with the finish reason and is not retried by generate', async () => {
  const { gemini, calls } = setup({
    handler: () => ({ text: '', candidates: [{ finishReason: 'MAX_TOKENS' }], promptFeedback: { blockReason: 'SAFETY' } }),
  })
  await assert.rejects(gemini.generate(REQUEST), error => {
    assert.ok(error instanceof EmptyResponseError)
    assert.equal(error.finishReason, 'MAX_TOKENS')
    assert.equal(error.blockReason, 'SAFETY')
    assert.match(error.message, /finishReason=MAX_TOKENS, blockReason=SAFETY/)
    return true
  })
  assert.equal(calls.length, 1)
})

test('generateJson parses the answer and asks for JSON output', async () => {
  const { gemini, calls } = setup({ handler: () => reply('```json\n{"displayName":"X"}\n```') })
  const result = await gemini.generateJson(REQUEST)
  assert.deepEqual(result.json, { displayName: 'X' })
  assert.equal(calls[0].config.responseMimeType, 'application/json')
})

test('generateJson retries once after an empty or invalid answer', async () => {
  const answers = [{ text: '', candidates: [{ finishReason: 'STOP' }] }, reply('not json'), reply('{"ok":true}')]
  const { gemini, calls } = setup({ jsonAttempts: 3, handler: (_, n) => answers[n - 1] })
  assert.deepEqual((await gemini.generateJson(REQUEST)).json, { ok: true })
  assert.equal(calls.length, 3)
})

test('generateJson gives up after jsonAttempts and reports the last problem', async () => {
  const { gemini, calls } = setup({ handler: () => reply('not json') })
  await assert.rejects(gemini.generateJson(REQUEST), InvalidJsonError)
  assert.equal(calls.length, 2)
})

test('generateJson does not retry API failures itself', async () => {
  const { gemini, calls } = setup({ handler: () => { throw apiError(400, 'bad request') } })
  await assert.rejects(gemini.generateJson(REQUEST), /bad request/)
  assert.equal(calls.length, 1)
})

test('stats add up tokens overall and per model', async () => {
  const { gemini } = setup({
    models: ['a', 'b'],
    handler: params => {
      if (params.model === 'a' && gemini.stats().requests >= 1) throw apiError(429, DAILY)
      return reply('ok', { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 3 })
    },
  })
  await gemini.generate(REQUEST)
  await gemini.generate(REQUEST)
  const stats = gemini.stats()
  assert.equal(stats.requests, 2)
  assert.equal(stats.promptTokens, 200)
  assert.equal(stats.outputTokens, 40)
  assert.equal(stats.thoughtsTokens, 6)
  assert.deepEqual(Object.keys(stats.byModel), ['a', 'b'])
  assert.equal(stats.byModel.b.promptTokens, 100)
})

test('validateModels returns the chain or names every model that failed', async () => {
  const ok = setup({ models: ['a', 'b'], handler: () => reply('x') })
  assert.deepEqual(await ok.gemini.validateModels(), ['a', 'b'])

  const bad = setup({
    models: ['a', 'missing', 'worse'],
    handler: () => reply('x'),
    get: async model => {
      if (model !== 'a') throw apiError(404, `models/${model} is not found\nsecond line`)
    },
  })
  await assert.rejects(bad.gemini.validateModels(), error => {
    assert.match(error.message, /missing: models\/missing is not found/)
    assert.match(error.message, /worse: models\/worse is not found/)
    assert.doesNotMatch(error.message, /second line/)
    assert.doesNotMatch(error.message, /\n  a:/)
    return true
  })
})

test('createGemini rejects unusable settings', () => {
  assert.throws(() => createGemini({ models: ['a'] }), /API key/)
  assert.throws(() => createGemini({ apiKey: 'k', models: [] }), /At least one/)
  assert.throws(() => createGemini({ apiKey: 'k', models: ['a'], rpm: 0 }), /rpm must be a positive number/)
})

test('readGeminiConfig requires a key and an explicit model', () => {
  assert.throws(() => readGeminiConfig({}), /GEMINI_API_KEY/)
  assert.throws(() => readGeminiConfig({ GEMINI_API_KEY: 'k' }), /GEMINI_MODEL/)
})

test('readGeminiConfig builds the model chain without duplicates and honours --no-fallback', () => {
  const env = { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'main', GEMINI_FALLBACK_MODELS: ' second , main,third ,, ' }
  const config = readGeminiConfig(env)
  assert.deepEqual(config.models, ['main', 'second', 'third'])
  assert.equal(config.hasFallback, true)
  assert.equal(config.rpm, 5)
  assert.equal(config.thinkingBudget, undefined)

  const single = readGeminiConfig(env, { useFallback: false })
  assert.deepEqual(single.models, ['main'])
  assert.equal(single.hasFallback, false)
})

test('readGeminiConfig validates rpm and thinking budget', () => {
  const base = { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm' }
  assert.equal(readGeminiConfig({ ...base, GEMINI_RPM: '15' }).rpm, 15)
  assert.throws(() => readGeminiConfig({ ...base, GEMINI_RPM: '0' }), /GEMINI_RPM/)
  assert.throws(() => readGeminiConfig({ ...base, GEMINI_RPM: 'fast' }), /GEMINI_RPM/)
  assert.equal(readGeminiConfig({ ...base, GEMINI_THINKING_BUDGET: '0' }).thinkingBudget, 0)
  assert.equal(readGeminiConfig({ ...base, GEMINI_THINKING_BUDGET: '-1' }).thinkingBudget, -1)
  assert.throws(() => readGeminiConfig({ ...base, GEMINI_THINKING_BUDGET: '-5' }), /GEMINI_THINKING_BUDGET/)
  assert.throws(() => readGeminiConfig({ ...base, GEMINI_THINKING_BUDGET: '1.5' }), /GEMINI_THINKING_BUDGET/)
})

test('a request without an answer is stopped and not sent again', async () => {
  const configs = []
  const gemini = createGemini({ apiKey: 'k', models: ['m'], rpm: 60000, clientFactory: () => ({ models: { generateContent: async ({ config }) => {
    configs.push(config.httpOptions)
    throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })
  } } }) })
  await assert.rejects(gemini.generateJson({ parts: [], timeoutMs: 180000 }), { name: 'RequestTimeoutError' })
  assert.deepEqual(configs, [{ timeout: 180000 }])
})
