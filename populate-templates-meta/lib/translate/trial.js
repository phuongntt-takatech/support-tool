import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/

export function trialDir(outputDir, name) {
  if (!NAME.test(name)) throw new Error('--trial must use only a-z, 0-9 and "-", for example: --trial a')
  return join(outputDir, 'trial', name)
}

export async function readTrial(directory) {
  try {
    return JSON.parse(await readFile(join(directory, 'trial.json'), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

/** One trial keeps one setup, otherwise its numbers would mix two models. */
export function trialSetup(saved, { model, noImage }, defaults) {
  const setup = {
    model: model ?? saved?.model ?? defaults.model,
    reviewModel: saved?.reviewModel ?? defaults.reviewModel,
    image: noImage ? false : saved?.image ?? true,
  }
  if (setup.model === setup.reviewModel) throw new Error('The trial model must differ from the review model (TRANSLATE_REVIEW_MODEL).')
  if (saved && (saved.model !== setup.model || saved.image !== setup.image)) {
    throw new Error(`This trial already uses ${saved.model}${saved.image ? '' : ' without the image'}. Use another --trial name.`)
  }
  return setup
}

export async function saveTrial(directory, setup) {
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'trial.json'), JSON.stringify(setup, null, 2))
}

/** Every run keeps its own file, rewritten after each template, so stopping halfway loses little. */
export async function createRunLog(directory, info, now = new Date()) {
  const folder = join(directory, 'runs')
  await mkdir(folder, { recursive: true })
  const file = join(folder, `${now.toISOString().replace(/[:.]/g, '-')}.json`)
  let queue = Promise.resolve()
  return usage => {
    const content = JSON.stringify({ startedAt: now.toISOString(), ...info, ...structuredClone(usage) }, null, 2)
    queue = queue.catch(() => {}).then(() => writeFile(file, content))
    return queue
  }
}

export async function readRuns(directory) {
  const folder = join(directory, 'runs')
  const names = await readdir(folder).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  return Promise.all(names.filter(name => name.endsWith('.json')).sort().map(async name => JSON.parse(await readFile(join(folder, name), 'utf8'))))
}
