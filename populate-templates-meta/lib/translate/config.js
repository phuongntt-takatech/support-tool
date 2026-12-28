import { readGeminiConfig } from '../gemini.js'

const DEFAULT_MODEL = 'gemini-3.8-flash'
const DEFAULT_REVIEW_MODEL = 'gemini-3.6-flash'
const listOf = value => (value ?? '').split(',').map(model => model.trim()).filter(Boolean)

/**
 * model and reviewModel are the fixed pair of a trial. models and reviewModels are the order in which a normal run
 * moves on when a model has no quota left: TRANSLATE_FALLBACK_MODELS, or else the list of the search tool.
 */
export function readTranslateConfig(env = process.env) {
  const chosen = env.TRANSLATE_MODEL?.trim()
  const model = chosen || DEFAULT_MODEL
  const reviewModel = env.TRANSLATE_REVIEW_MODEL?.trim() || DEFAULT_REVIEW_MODEL
  if (model === reviewModel) throw new Error('TRANSLATE_REVIEW_MODEL must differ from TRANSLATE_MODEL.')

  const own = listOf(env.TRANSLATE_FALLBACK_MODELS)
  const list = own.length ? [model, ...own] : [...listOf(chosen), ...listOf(env.GEMINI_MODEL), ...listOf(env.GEMINI_FALLBACK_MODELS)]
  const models = [...new Set(list)]
  if (!models.some(item => item !== reviewModel)) models.unshift(model)

  // The review takes the models after its own first, so it does not use up the best models for translating.
  const position = models.indexOf(reviewModel)
  const reviewModels = [reviewModel, ...models.slice(position + 1), ...models.slice(0, Math.max(position, 0)).reverse()]
  const { apiKey, rpm } = readGeminiConfig({ ...env, GEMINI_MODEL: model, GEMINI_FALLBACK_MODELS: '' })
  return { apiKey, rpm, model, reviewModel, models, reviewModels: [...new Set(reviewModels)] }
}
