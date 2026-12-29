import { readGeminiConfig } from '../gemini.js'

const DEFAULT_MODEL = 'gemini-3.8-flash'
const DEFAULT_REVIEW_MODEL = 'gemini-3.6-flash'
export const isLite = model => /(^|-)lite(-|$)/i.test(model)
const listOf = value => (value ?? '').split(',').map(model => model.trim()).filter(Boolean)

/**
 * model and reviewModel are the fixed pair of a trial. models and reviewModels are the order in which a normal run
 * moves on when a model has no quota left: TRANSLATE_FALLBACK_MODELS, or else the list of the search tool.
 * Lite models misspell words in many languages, so they only read posters and review, unless TRANSLATE_MODEL names one.
 */
export function readTranslateConfig(env = process.env) {
  const chosen = env.TRANSLATE_MODEL?.trim()
  const model = chosen || DEFAULT_MODEL
  const own = listOf(env.TRANSLATE_FALLBACK_MODELS)
  const list = own.length ? [model, ...own] : [...listOf(chosen), ...listOf(env.GEMINI_MODEL), ...listOf(env.GEMINI_FALLBACK_MODELS)]
  const listed = [...new Set(list)]
  const lite = listed.filter(item => isLite(item) && item !== chosen)
  const reviewModel = env.TRANSLATE_REVIEW_MODEL?.trim() || lite[0] || DEFAULT_REVIEW_MODEL
  if (model === reviewModel) throw new Error('TRANSLATE_REVIEW_MODEL must differ from TRANSLATE_MODEL.')
  const models = listed.filter(item => !lite.includes(item))
  if (!models.some(item => item !== reviewModel)) models.unshift(model)

  // With lite models the review never takes quota from the translation. Without them it starts at the models after its own.
  const position = models.indexOf(reviewModel)
  const reviewModels = [reviewModel, ...(lite.length ? lite : [...models.slice(position + 1), ...models.slice(0, Math.max(position, 0)).reverse()])]
  const { apiKey, rpm } = readGeminiConfig({ ...env, GEMINI_MODEL: model, GEMINI_FALLBACK_MODELS: '' })
  return { apiKey, rpm, model, reviewModel, models, reviewModels: [...new Set(reviewModels)] }
}
