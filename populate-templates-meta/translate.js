#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import pLimit from 'p-limit'
import { loadEnvFile } from './lib/env.js'
import { listCategories } from './lib/tree.js'
import { classifyLayers } from './lib/translate/classify.js'
import { connectFirebase, readTree } from './lib/translate/firebase.js'
import { renderListConsole, renderListCsv } from './lib/translate/list.js'
import { downloadTemplate } from './lib/translate/template.js'

const projectDir = dirname(fileURLToPath(import.meta.url))
const outputDir = join(projectDir, 'output', 'translate')
const DOWNLOADS = 6

const USAGE = `Usage:
  node translate.js list --collection "New Year"   list the text to translate and the text to keep (read-only)
  node translate.js list --all                     every category

Reads Firebase debug only. The CSV goes to output/translate/list/.`

async function runList({ collection, all }) {
  if (Boolean(collection) === Boolean(all)) throw new Error('Choose either --collection <name> or --all.')
  await loadEnvFile(join(projectDir, '.env'))
  const { db, bucket, close } = await connectFirebase(projectDir)
  try {
    const categories = listCategories(await readTree(db), { only: collection })
    if (!categories.length) throw new Error(`No category matches "${collection}" in the debug tree.`)

    const limit = pLimit(DOWNLOADS)
    const jobs = categories.flatMap(({ title, zips }) => zips.map(zip => ({ category: title, zip })))
    console.log(`Đọc ${jobs.length} template trong ${categories.length} category...`)
    const failures = []
    const results = await Promise.all(jobs.map(job => limit(async () => {
      try {
        const { layers } = await downloadTemplate(bucket, job.category, job.zip)
        return { ...job, layers: classifyLayers(layers) }
      } catch (error) {
        failures.push({ ...job, error: error.message })
        return null
      }
    })))
    const templates = results.filter(Boolean)

    const file = join(outputDir, 'list', `${all ? 'all' : categories[0].key}.csv`)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, renderListCsv(templates))
    console.log(renderListConsole(templates))
    console.log(`\nCSV: ${file}`)
    for (const failure of failures) console.error(`LỖI ${failure.category}/${failure.zip}: ${failure.error}`)
    if (failures.length) process.exitCode = 1
  } finally {
    await close()
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { collection: { type: 'string' }, all: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  })
  if (values.help || !positionals.length) return console.log(USAGE)
  if (positionals.length !== 1 || positionals[0] !== 'list') throw new Error(`Unknown command: ${positionals.join(' ')}\n${USAGE}`)
  return runList(values)
}

try {
  await main()
} catch (error) {
  console.error(`Error: ${error.message}`)
  process.exitCode = 1
}
