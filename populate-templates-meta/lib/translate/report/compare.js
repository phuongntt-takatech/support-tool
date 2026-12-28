import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIMITS } from '../evaluate.js'
import { LANGUAGE_CODES } from '../languages.js'
import { describeIssue, unstack } from '../verify.js'
import { languageName, pageId, renderPage, RTL } from './build.js'
import { exists, imageFile } from './write.js'

const assetDir = fileURLToPath(new URL('./assets/', import.meta.url))

function answerOf(draft, language, id) {
  const entry = draft.languages[language]
  const layer = entry.layers[id]
  const show = text => (text && draft.source[id]?.stacked ? unstack(text) : text ?? '')
  const review = layer?.edited ? layer.was?.review : layer?.review
  return {
    text: show(layer?.edited ? layer.before : layer?.text),
    kept: draft.source[id]?.reason === 'decoration',
    edited: layer?.edited ? show(layer.text) : null,
    back: review?.back ?? '',
    doubt: review?.ok === false ? review.issue || 'AI nghi có lỗi' : '',
    issues: entry.issues.filter(issue => issue.layer === id).map(describeIssue),
  }
}

/** trials: [{ name, setup, drafts, runs }], evaluation: the result of evaluateTrials for the same trials. */
export function compareData({ trials, evaluation, population, rpm, images = {}, createdAt = new Date().toISOString() }) {
  const { pairs } = evaluation
  const find = (trial, draft) => trial.drafts.find(item => item.categoryKey === draft.categoryKey && item.zipKey === draft.zipKey)
  const templates = trials[0].drafts.map(draft => {
    const languages = LANGUAGE_CODES.filter(language => pairs.has(`${draft.categoryKey}/${draft.zipKey}|${language}`))
    return {
      category: draft.category, zip: draft.zip, image: images[pageId(draft)] ?? null,
      rows: Object.fromEntries(languages.map(language => [language, Object.entries(draft.source)
        .filter(([id]) => trials.some(trial => find(trial, draft).source[id]?.action !== 'keep'))
        .map(([id, source]) => ({ id, source: source.text, answers: trials.map(trial => answerOf(find(trial, draft), language, id)) }))
        .filter(row => row.answers.some(answer => answer.text || answer.issues.length))])),
    }
  }).filter(template => Object.keys(template.rows).length)
  const used = LANGUAGE_CODES.filter(code => templates.some(template => template.rows[code]))
  return {
    createdAt, rpm, limits: LIMITS, population: population.withText, pairs: pairs.size,
    languages: used.map(code => ({ code, name: languageName(code), rtl: RTL.includes(code) })),
    trials: evaluation.trials,
    templates,
  }
}

export async function writeCompare({ directory, name, data }) {
  await mkdir(join(directory, 'assets'), { recursive: true })
  for (const asset of ['report.css', 'common.js', 'compare-page.js']) await copyFile(join(assetDir, asset), join(directory, 'assets', asset))
  const file = join(directory, `${name}.html`)
  await writeFile(file, renderPage({ title: `So sánh bản thử: ${name}`, script: 'compare-page.js', data, root: '' }))
  return file
}

export async function findImages(directory, drafts) {
  const images = {}
  for (const draft of drafts) if (await exists(imageFile(directory, draft))) images[pageId(draft)] = `images/${pageId(draft)}.webp`
  return images
}
