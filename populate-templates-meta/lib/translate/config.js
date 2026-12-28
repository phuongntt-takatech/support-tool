import { readGeminiConfig } from '../gemini.js'

const DEFAULT_MODEL = 'gemini-3.8-flash'
const DEFAULT_REVIEW_MODEL = 'gemini-3.6-flash'

/** The translate tool has its own models; the API key and the request rate are shared with the search tool. */
export function readTranslateConfig(env = process.env) {
  const model = env.TRANSLATE_MODEL?.trim() || DEFAULT_MODEL
  const reviewModel = env.TRANSLATE_REVIEW_MODEL?.trim() || DEFAULT_REVIEW_MODEL
  if (model === reviewModel) throw new Error('TRANSLATE_REVIEW_MODEL must differ from TRANSLATE_MODEL.')
  const { apiKey, rpm } = readGeminiConfig({ ...env, GEMINI_MODEL: model, GEMINI_FALLBACK_MODELS: '' })
  return { apiKey, rpm, model, reviewModel }
}
