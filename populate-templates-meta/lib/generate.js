import AdmZip from 'adm-zip'
import { generateAIMeta, translateExistingMeta } from './aiMeta.js'
import { dominantColorsFromWebp } from './colors.js'
import { encodeKey } from './keys.js'
import { orientationFromTemplateJson } from './orientation.js'
import { PROMPT_VERSION, SCHEMA_VERSION } from './schema.js'
import { searchCandidatesFromTemplateJson } from './searchContent.js'

export function translationsTreeHas(tree, language, collectionKey, encodedZip) {
  return Boolean(tree?.[language]?.[collectionKey]?.[encodedZip])
}

export async function createDraftRecord(context) {
  const { collectionKey, collectionTitle, zipName } = context
  try {
    if (!context.force && context.baseEntry) return await createPatchRecord(context)

    const generated = await generateOne({ ...context, folder: collectionTitle })
    return {
      kind: 'generate',
      collectionKey,
      collectionTitle,
      zip: zipName,
      encodedZip: context.baseEntry?.encodedKey ?? encodeKey(zipName),
      base: generated.base,
      translations: generated.translations,
      diagnostics: generated.diagnostics,
    }
  } catch (err) {
    err.templateContext = { collectionKey, collectionTitle, zipName }
    throw err
  }
}

/** True when Firebase already holds the metadata and every requested translation. */
export function isUpToDate({ force, baseEntry, languages, translationsTree, collectionKey }) {
  return !force && Boolean(baseEntry)
    && languages.every(language => translationsTreeHas(translationsTree, language, collectionKey, baseEntry.encodedKey))
}

async function createPatchRecord({ gemini, languages, translationsTree, collectionKey, collectionTitle, zipName, baseEntry }) {
  const missing = languages.filter(language => !translationsTreeHas(translationsTree, language, collectionKey, baseEntry.encodedKey))
  if (!missing.length) return null

  const meta = baseEntry.value ?? {}
  if (!meta.displayName) throw new Error('base metadata is missing displayName; regenerate the template metadata first')

  const translations = await translateExistingMeta({
    gemini,
    base: translationSource(meta, collectionTitle),
    languages: missing,
  })
  if (!Object.keys(translations).length) {
    throw new Error(`translation returned no usable language (${missing.join(', ')})`)
  }
  return {
    kind: 'patch',
    collectionKey,
    collectionTitle,
    zip: zipName,
    encodedZip: baseEntry.encodedKey,
    translations,
    diagnostics: { missingLanguages: missing.filter(language => !translations[language]) },
  }
}

export async function generateOne({ gemini, bucket, folder, zipName, languages, now = () => new Date() }) {
  const [zipBuffer] = await bucket.file(`poster-maker/templates/${folder}/${zipName}`).download()
  const entries = new AdmZip(zipBuffer).getEntries()
  const jsonEntry = entries.find(entry => entry.entryName.toLowerCase().endsWith('.json'))
  const previewEntry = entries.find(entry => /preview\.webp$/i.test(entry.entryName))
    || entries.find(entry => /\.webp$/i.test(entry.entryName))
  if (!jsonEntry) throw new Error('no JSON in zip')
  if (!previewEntry) throw new Error('no preview.webp in zip')

  const json = JSON.parse(jsonEntry.getData().toString('utf8'))
  const previewBuffer = previewEntry.getData()
  const orientation = orientationFromTemplateJson(json)
  if (!orientation) throw new Error('cannot determine orientation (no usable ratio in the template JSON)')

  const { candidates, dropped } = searchCandidatesFromTemplateJson(json)
  const colors = await dominantColorsFromWebp(previewBuffer)
  const ai = await generateAIMeta({
    gemini,
    previewBuffer,
    candidates,
    droppedLines: dropped,
    category: folder,
    languages,
    colors,
    orientation,
  })

  const base = {
    zip: zipName,
    displayName: ai.displayName,
    category: folder,
    colors,
    styles: ai.styles,
    orientation,
    tags: ai.tags,
    searchContent: ai.searchContent,
    schemaVersion: SCHEMA_VERSION,
    generatedAt: now().toISOString(),
  }

  const translations = { ...ai.translations }
  const diagnostics = { ...ai.diagnostics, supplemented: [], model: ai.model, promptVersion: PROMPT_VERSION }
  if (diagnostics.missingLanguages.length) {
    try {
      const supplement = await translateExistingMeta({
        gemini,
        base: translationSource(base),
        languages: diagnostics.missingLanguages,
      })
      Object.assign(translations, supplement)
      diagnostics.supplemented = Object.keys(supplement)
    } catch (err) {
      console.warn(`[${folder}/${zipName}] translation supplement failed: ${err.message}`)
    }
    diagnostics.missingLanguages = languages.filter(language => !translations[language])
  }
  return { base, translations, diagnostics }
}

function translationSource(meta, category = meta.category) {
  return {
    displayName: meta.displayName ?? '',
    category: category ?? '',
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    searchContent: Array.isArray(meta.searchContent) ? meta.searchContent : [],
  }
}
