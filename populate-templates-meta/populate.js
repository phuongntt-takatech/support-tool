#!/usr/bin/env node
// Generate reviewed metadata drafts and publish them to the split Firebase schema.

import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadEnvFile } from './lib/env.js'
import { encodeKey } from './lib/keys.js'
import { parseLanguageList } from './lib/locales.js'
import { PROMPT_VERSION, SCHEMA_VERSION } from './lib/schema.js'

const projectDir = dirname(fileURLToPath(import.meta.url))

await loadEnvFile(join(projectDir, '.env'))

{
  const marker = join(projectDir, 'node_modules', 'firebase-admin', 'package.json')
  try {
    await access(marker)
  } catch {
    console.log('[preflight] node_modules missing — running npm install...')
    const result = spawnSync('npm', ['install', '--no-audit', '--no-fund'], {
      cwd: projectDir,
      stdio: 'inherit',
    })
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
}

function metaTarget(treePath, metaRoot) {
  return {
    treePath,
    basePath: `${metaRoot}/base`,
    translationsPath: `${metaRoot}/translations`,
    metaVersionPath: `${metaRoot}/versions/base`,
    langVersionPath: lang => `${metaRoot}/versions/${lang}`,
  }
}

const TARGETS = {
  debug: metaTarget('poster-maker/debug-template-tree', 'poster-maker/debug-template-meta'),
  production: metaTarget('poster-maker/template-tree', 'poster-maker/template-meta'),
}

const GENERATE_ONLY_FLAGS = {
  '--force': 'force',
  '--regenerate': 'regenerate',
  '--resume': 'resume',
  '--retry-failed': 'retryFailed',
  '--accept-config-change': 'acceptConfigChange',
  '--no-fallback': 'noFallback',
}
const PUBLISH_ONLY_FLAGS = {
  '--dry-run': 'dryRun',
  '--confirm': 'confirm',
  '--allow-partial': 'allowPartial',
  '--interactive': 'interactive',
}

const cli = await parseCliArgs(process.argv.slice(2))
if (cli.exit) process.exit(0)
if (cli.help) {
  printHelp()
  process.exit(0)
}

const { initializeApp, cert, getApps, deleteApp } = await import('firebase-admin/app')
const { getDatabase } = await import('firebase-admin/database')
const { getStorage } = await import('firebase-admin/storage')
const pLimit = (await import('p-limit')).default
const { createGemini, readGeminiConfig } = await import('./lib/gemini.js')
const { createDraftRecord } = await import('./lib/generate.js')
const { listCategories } = await import('./lib/tree.js')
const { configDifferences, createDraftSaver, describeConfig, partitionPlans } = await import('./lib/draft.js')
const { processPlans } = await import('./lib/runner.js')
const { dedupeNames } = await import('./lib/dedupe.js')
const { requestRenames } = await import('./lib/aiMeta.js')
const { assertValidDraft } = await import('./lib/validate.js')
const { archivePath, buildUpdates, chunkUpdates, estimateBytes, selectPublishable } = await import('./lib/publish.js')
const { checkConsistency } = await import('./lib/check.js')
const { MAX_FLAGGED_TILES, analyzeDraft, renderConsole, renderCsv, renderHtml } = await import('./lib/report.js')
const sharp = (await import('sharp')).default

const options = applyCliOptions(cli)
const env = {
  FIREBASE_SERVICE_ACCOUNT: process.env.FIREBASE_SERVICE_ACCOUNT,
  FIREBASE_DB_URL: process.env.FIREBASE_DB_URL,
  FIREBASE_STORAGE_BUCKET: process.env.FIREBASE_STORAGE_BUCKET,
  CONCURRENCY: process.env.CONCURRENCY || '2',
  ONLY_COLLECTION: process.env.ONLY_COLLECTION || '',
  SKIP_COLLECTIONS: process.env.SKIP_COLLECTIONS || '',
  FORCE: process.env.FORCE || 'false',
  PUBLISH_BATCH_MB: process.env.PUBLISH_BATCH_MB || '8',
}

const target = TARGETS[options.target]
const draftSource = options.source || options.target
const outputDir = resolve(projectDir, 'output')
const draftPath = join(outputDir, draftSource, 'draft.json')
const languages = parseLanguageList(process.env.LANGUAGES)
const skipCollections = new Set(env.SKIP_COLLECTIONS.split(',').map(s => s.trim()).filter(Boolean))
const force = env.FORCE === 'true'

if (!Number.isInteger(Number(env.CONCURRENCY)) || Number(env.CONCURRENCY) < 1) {
  throw new Error('CONCURRENCY must be a positive integer.')
}
const limit = pLimit(Number(env.CONCURRENCY))
if (!(Number(env.PUBLISH_BATCH_MB) > 0)) throw new Error('PUBLISH_BATCH_MB must be a positive number.')
const publishBatchBytes = Number(env.PUBLISH_BATCH_MB) * 1_000_000

async function main() {
  if (options.action === 'check') return runCheck()
  if (options.action === 'report') return runReport()

  if (options.action === 'generate') {
    await checkDraftBeforeGeneration()
    assertRequiredConfig({
      FIREBASE_SERVICE_ACCOUNT: env.FIREBASE_SERVICE_ACCOUNT,
      FIREBASE_DB_URL: env.FIREBASE_DB_URL,
      FIREBASE_STORAGE_BUCKET: env.FIREBASE_STORAGE_BUCKET,
    })
    return generateDraft(await prepareGemini())
  }

  if (options.target === 'production' && !options.dryRun && process.env.ALLOW_PRODUCTION !== 'true') {
    throw new Error('Publishing to PRODUCTION is blocked. Reviewers set ALLOW_PRODUCTION=true for the run; --dry-run needs no permission.')
  }
  const draft = JSON.parse(await readFile(draftPath, 'utf8'))
  assertValidDraft(draft, { targets: Object.keys(TARGETS) })
  if (draft.failures.length > 0 && !options.allowPartial) {
    throw new Error(`Draft has ${draft.failures.length} failed template(s). Fix/regenerate them or use --allow-partial to publish only successful records.`)
  }
  return publishDraft(draft)
}

async function parseCliArgs(args) {
  if (args.length === 0 || args[0] === 'menu') return showActionMenu()
  const parsed = { action: args[0], target: '', source: '', collection: '' }
  if (parsed.action === '--help' || parsed.action === '-h') return { help: true }
  if (!['generate', 'publish', 'check', 'report'].includes(parsed.action)) {
    throw new Error('Choose generate, publish, check or report. Use --help for examples.')
  }

  for (let index = 1; index < args.length; index++) {
    const arg = args[index]
    if (['--target', '--from', '--collection', '--sample'].includes(arg)) {
      const value = args[++index]
      if (!value || value.startsWith('--')) throw new Error(`Missing value after ${arg}`)
      parsed[{ '--target': 'target', '--from': 'source', '--collection': 'collection', '--sample': 'sample' }[arg]] = value
    } else if (GENERATE_ONLY_FLAGS[arg] || PUBLISH_ONLY_FLAGS[arg]) {
      parsed[GENERATE_ONLY_FLAGS[arg] ?? PUBLISH_ONLY_FLAGS[arg]] = true
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  if (!Object.hasOwn(TARGETS, parsed.target)) throw new Error('Specify --target debug or --target production.')
  if (parsed.source && !Object.hasOwn(TARGETS, parsed.source)) throw new Error('Specify --from debug or --from production.')
  if (parsed.source && parsed.action !== 'publish') throw new Error('--from can only be used with publish.')
  if (parsed.collection && parsed.action !== 'generate') throw new Error('--collection can only be used with generate.')
  if (parsed.sample !== undefined) {
    if (parsed.action !== 'report') throw new Error('--sample can only be used with report.')
    if (!/^\d+$/.test(parsed.sample)) throw new Error('--sample must be a whole number.')
    parsed.sample = Number(parsed.sample)
  }
  if (Object.values(GENERATE_ONLY_FLAGS).some(name => parsed[name]) && parsed.action !== 'generate') {
    throw new Error('--force, --regenerate, --resume, --retry-failed, --accept-config-change and --no-fallback can only be used with generate.')
  }
  if (Object.values(PUBLISH_ONLY_FLAGS).some(name => parsed[name]) && parsed.action !== 'publish') {
    throw new Error('--dry-run, --confirm, --allow-partial and --interactive can only be used with publish.')
  }
  if (parsed.retryFailed) parsed.resume = true
  if (parsed.resume && parsed.regenerate) throw new Error('--resume and --regenerate cannot be combined.')
  if ([parsed.dryRun, parsed.confirm, parsed.interactive].filter(Boolean).length > 1) {
    throw new Error('Choose only one of --dry-run, --confirm, or --interactive.')
  }
  if (parsed.allowPartial && parsed.dryRun) throw new Error('--allow-partial cannot be combined with --dry-run.')
  return parsed
}

async function showActionMenu() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Interactive menu requires a terminal. Run npm start from PowerShell or VS Code terminal.')
  }
  const { createInterface } = await import('node:readline/promises')
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log(`\nPosterMaker template metadata
  1. Create a metadata draft from DEBUG
  2. Continue an unfinished DEBUG draft
  3. Report on the DEBUG draft
  4. Publish the reviewed draft to DEBUG
  5. Publish the reviewed DEBUG draft to PRODUCTION
  6. Exit`)
    const answer = (await terminal.question('Choose 1-6: ')).trim()
    const choices = {
      '1': { action: 'generate', target: 'debug' },
      '2': { action: 'generate', target: 'debug', resume: true },
      '3': { action: 'report', target: 'debug' },
      '4': { action: 'publish', target: 'debug', interactive: true },
      '5': { action: 'publish', target: 'production', source: 'debug', interactive: true },
    }
    if (answer === '6') return { exit: true }
    if (!choices[answer]) throw new Error('Invalid selection. Run npm start and choose 1 through 6.')
    return choices[answer]
  } finally {
    terminal.close()
  }
}

function applyCliOptions(parsed) {
  if (parsed.exit || parsed.help) return parsed
  if (parsed.collection) process.env.ONLY_COLLECTION = parsed.collection
  if (parsed.force) process.env.FORCE = 'true'
  if (parsed.action === 'generate' && parsed.regenerate) process.env.REGENERATE_DRAFT = 'true'
  return parsed
}

function printHelp() {
  console.log(`Usage:
  npm start

Advanced:
  node populate.js generate --target debug [--collection Wedding] [--force] [--no-fallback]
  node populate.js generate --target debug --regenerate          replace the existing draft
  node populate.js generate --target debug --resume              continue an unfinished draft
  node populate.js generate --target debug --retry-failed        continue and redo failed templates
                                                                 (add --accept-config-change after changing model or languages)
  node populate.js publish --target debug [--dry-run | --confirm | --interactive]
  node populate.js publish --target production --from debug [--dry-run | --confirm | --interactive]
                                                                 (writing to production needs ALLOW_PRODUCTION=true)
  node populate.js check --target debug                          compare the metadata with the template tree (read-only)
  node populate.js report --target debug [--sample 30]           review the draft: console summary, CSV and HTML contact sheet
                                                                 (set PREVIEW_ROOT to the templates_thumbnail_pack folder to show previews)

Menu is recommended. Everything the tool writes goes to output/<target>/ (draft.json, archive/, report/).`)
}

function assertRequiredConfig(config) {
  for (const [key, value] of Object.entries(config)) {
    if (!value) throw new Error(`Missing env: ${key}`)
  }
}

async function readExistingDraft() {
  let text
  try {
    text = await readFile(draftPath, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  try {
    const draft = JSON.parse(text)
    return { complete: draft?.complete === true, records: Array.isArray(draft?.records) ? draft.records.length : 0 }
  } catch {
    return { complete: false, records: 0 }
  }
}

async function checkDraftBeforeGeneration() {
  const existing = await readExistingDraft()
  if (options.resume) {
    if (!existing) throw new Error(`No draft to resume at ${draftPath}. Start one with generate first.`)
    return
  }
  if (!existing) return
  if (process.env.REGENERATE_DRAFT === 'true') return
  throw new Error(existing.complete
    ? `Draft already exists: ${draftPath}. Review it, extend it with --resume or --retry-failed, or replace it with --regenerate.`
    : `Draft ${draftPath} is unfinished (${existing.records} records). Continue it with --resume, or discard it with --regenerate.`)
}

async function prepareGemini() {
  const config = readGeminiConfig(process.env, { useFallback: !options.noFallback })
  const gemini = createGemini({
    ...config,
    onEvent: event => console.warn(`[model] switched ${event.from} -> ${event.to} (${event.reason})`),
  })
  console.log(`Models: ${config.models.join(' -> ')} (requests per minute: ${config.rpm}, concurrency: ${env.CONCURRENCY})`)
  if (!config.hasFallback) {
    console.warn('Warning: no fallback model configured; generation stops when the daily quota is reached.')
  }
  await gemini.validateModels()
  return gemini
}

async function initializeFirebase({ includeStorage = false } = {}) {
  const credentialPath = resolve(projectDir, env.FIREBASE_SERVICE_ACCOUNT)
  const serviceAccount = JSON.parse(await readFile(credentialPath, 'utf8'))
  initializeApp({
    credential: cert(serviceAccount),
    databaseURL: env.FIREBASE_DB_URL,
    ...(includeStorage ? { storageBucket: env.FIREBASE_STORAGE_BUCKET } : {}),
  })
  return {
    db: getDatabase(),
    ...(includeStorage ? { bucket: getStorage().bucket() } : {}),
  }
}

async function confirmConfigChange(differences) {
  console.warn(`The draft was started with a different configuration: ${differences.join('; ')}`)
  if (options.acceptConfigChange) return
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Re-run with --accept-config-change to continue this draft with the new configuration.')
  }
  const { createInterface } = await import('node:readline/promises')
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = (await terminal.question('Records from both runs will not be consistent. Continue anyway? (y/N) ')).trim().toLowerCase()
    if (answer !== 'y' && answer !== 'yes') throw new Error('Resume cancelled.')
  } finally {
    terminal.close()
  }
}

async function openDraft(gemini, sourceTreePath, config) {
  const run = { startedAt: new Date().toISOString(), models: gemini.models, retryFailed: Boolean(options.retryFailed) }
  if (!options.resume) {
    if (process.env.REGENERATE_DRAFT === 'true' && await readExistingDraft()) {
      console.warn(`Existing draft moved to ${await archiveDraft('replaced')}`)
    }
    return {
      formatVersion: 3,
      generatedAt: run.startedAt,
      sourceTarget: options.target,
      sourceTreePath,
      languages,
      models: gemini.models,
      config,
      complete: false,
      runs: [{ ...run, kind: 'start' }],
      records: [],
      failures: [],
    }
  }

  let draft
  try {
    draft = JSON.parse(await readFile(draftPath, 'utf8'))
  } catch (err) {
    throw new Error(`Cannot read the draft to resume (${draftPath}): ${err.message}`)
  }
  if (!draft || draft.formatVersion !== 3 || draft.sourceTarget !== options.target
    || !Array.isArray(draft.records) || !Array.isArray(draft.failures)) {
    throw new Error('The existing draft cannot be resumed: expected a formatVersion 3 draft for the same target.')
  }
  const differences = configDifferences(draft.config, config)
  if (differences.length) await confirmConfigChange(differences)

  draft.languages = languages
  draft.models = gemini.models
  draft.config = config
  draft.complete = false
  draft.runs = [...(Array.isArray(draft.runs) ? draft.runs : []), { ...run, kind: 'resume' }]
  return draft
}

async function generateDraft(gemini) {
  const { db, bucket } = await initializeFirebase({ includeStorage: true })
  const sourceTreePath = target.treePath
  const config = describeConfig({ languages, models: gemini.models, schemaVersion: SCHEMA_VERSION, promptVersion: PROMPT_VERSION })
  const draft = await openDraft(gemini, sourceTreePath, config)

  console.log(`Read tree: ${sourceTreePath}`)
  console.log(`Base metadata target: ${target.basePath}/<category>/<zip>`)
  console.log(`Translations target: ${target.translationsPath}/<lang>/<category>/<zip>`)
  console.log(`Languages: ${languages.join(', ') || 'none'}`)
  console.log(`Draft file: ${draftPath}${options.resume ? ` (resuming, ${draft.records.length} records so far)` : ''}`)

  const tree = (await db.ref(sourceTreePath).once('value')).val() || {}
  const translationsTree = (await db.ref(target.translationsPath).once('value')).val() || {}
  const categories = listCategories(tree, { only: env.ONLY_COLLECTION, skip: skipCollections })
  const plans = []
  const publishedNames = new Map()

  for (const category of categories) {
    if (category.duplicates.length) {
      console.warn(`[${category.title}] ignored ${category.duplicates.length} duplicate zip name(s) in the tree`)
    }
    const existingBase = (await db.ref(`${target.basePath}/${category.key}`).once('value')).val() || {}
    publishedNames.set(category.key, Object.values(existingBase)
      .filter(meta => meta?.zip && meta?.displayName)
      .map(meta => ({ zip: meta.zip, name: meta.displayName })))

    for (const zipName of category.zips) {
      const encodedZip = encodeKey(zipName)
      let baseEntry = existingBase[encodedZip]
        ? { encodedKey: encodedZip, value: existingBase[encodedZip] }
        : null
      if (!baseEntry) {
        const byZip = Object.entries(existingBase).find(([, value]) => value?.zip === zipName)
        if (byZip) baseEntry = { encodedKey: byZip[0], value: byZip[1] }
      }
      plans.push({
        gemini,
        bucket,
        languages,
        force,
        translationsTree,
        collectionKey: category.key,
        collectionTitle: category.title,
        zipName,
        baseEntry,
      })
    }
  }

  const { toRun, resumed, retried, failures } = options.resume
    ? partitionPlans(plans, draft, { retryFailed: options.retryFailed })
    : { toRun: plans, resumed: 0, retried: 0, failures: draft.failures }
  draft.failures = failures

  const saver = createDraftSaver({ write: () => writeJsonAtomically(draftPath, draft) })
  await saver.flush()
  console.log(`Templates listed ${plans.length}; ${options.resume ? `${resumed} already in the draft, ${failures.length} earlier failures ${options.retryFailed ? 'kept' : 'left alone'}${retried ? `, ${retried} retried` : ''}; ` : ''}processing ${toRun.length}.`)

  const stop = { reason: null }
  const onInterrupt = async () => {
    stop.reason ??= 'interrupt'
    console.warn('\nInterrupted: saving the draft...')
    try {
      await saver.flush()
    } finally {
      console.warn(`Draft saved (${draft.records.length} records). Continue with --resume.`)
      process.exit(130)
    }
  }
  process.once('SIGINT', onInterrupt)

  const outcome = await processPlans({
    plans: toRun,
    draft,
    runOne: createDraftRecord,
    limit,
    saver,
    stop,
    onProgress: ({ done, total, outcome, plan }) => {
      if (outcome === 'generated' || outcome === 'patched') console.log(`[${done}/${total}] ${plan.collectionTitle}/${plan.zipName}`)
    },
    onFailure: failure => console.error(`[${failure.collectionTitle || failure.collectionKey || 'template'}/${failure.zip || 'unknown'}] FAILED: ${failure.error}`),
  })
  process.off('SIGINT', onInterrupt)

  console.log('---')
  if (!stop.reason) await renameDuplicateNames(gemini, draft, publishedNames)
  if (stop.reason === 'quota') {
    await saver.flush()
    console.warn('Stopped: the daily Gemini quota is used up for every configured model.')
    console.warn(`Saved ${draft.records.length} records; ${outcome.pending} templates are still to do.`)
    console.warn(`Resume with: node populate.js generate --target ${options.target} --resume`)
    console.warn('The daily quota resets at midnight Pacific time (about 14:00-15:00 in Vietnam).')
    printGeminiUsage(gemini.stats())
    process.exitCode = 2
    return
  }

  draft.records.sort((a, b) => `${a.collectionKey}/${a.zip}`.localeCompare(`${b.collectionKey}/${b.zip}`))
  draft.complete = true
  await saver.flush()
  console.log(`Generated ${outcome.generated}, patched ${outcome.patched}, skipped ${outcome.skipped}, failed ${outcome.failed}${resumed ? `, resumed ${resumed}` : ''}, total ${plans.length}`)
  if (draft.failures.length) console.warn(`The draft holds ${draft.failures.length} failed template(s); fix them or run with --retry-failed.`)
  printGeminiUsage(gemini.stats())
  console.log(`Review the draft file before publishing: ${draftPath}`)
  if (draft.failures.length > 0) process.exitCode = 1
}

async function renameDuplicateNames(gemini, draft, publishedNames) {
  const summary = await dedupeNames({
    records: draft.records,
    publishedNames,
    languages,
    rename: ({ plan, batch }) => requestRenames({ gemini, plan, batch, languages }),
    log: console.warn,
  })
  if (summary.requests) {
    console.log(`Duplicate names: ${summary.renamed} renamed by the model, ${summary.fallback} given a colour prefix, ${summary.unresolved} still duplicated (${summary.requests} request${summary.requests === 1 ? '' : 's'})`)
  }
  if (summary.stoppedByQuota) console.warn('The daily quota ran out before every duplicate name was handled; the next run continues.')
}

function printGeminiUsage(usage) {
  console.log(`Gemini: ${usage.requests} requests, ${usage.promptTokens} prompt + ${usage.outputTokens} output tokens`)
  for (const [model, entry] of Object.entries(usage.byModel)) {
    console.log(`  ${model}: ${entry.requests} requests`)
  }
  for (const event of usage.switches) {
    console.log(`  switched ${event.from} -> ${event.to} (${event.reason}) at ${event.at}`)
  }
}

const MAX_LISTED = 20

function printList(lines, indent = '  ') {
  for (const line of lines.slice(0, MAX_LISTED)) console.log(`${indent}${line}`)
  if (lines.length > MAX_LISTED) console.log(`${indent}... and ${lines.length - MAX_LISTED} more`)
}

async function readTreeCategories(db, treePath) {
  return listCategories((await db.ref(treePath).once('value')).val() || {})
}

async function publishDraft(draft) {
  const destination = TARGETS[options.target]
  const label = options.target.toUpperCase()

  assertRequiredConfig({
    FIREBASE_SERVICE_ACCOUNT: env.FIREBASE_SERVICE_ACCOUNT,
    FIREBASE_DB_URL: env.FIREBASE_DB_URL,
  })
  const { db } = await initializeFirebase()
  const categories = await readTreeCategories(db, destination.treePath)
  const { publishable, skipped } = selectPublishable(draft.records, categories)

  if (skipped.length) {
    console.warn(`Skipping ${skipped.length} record(s) that do not exist in ${destination.treePath}:`)
    printList(skipped.map(item => `${item.collectionKey}/${item.zip} (${item.reason})`))
  }
  if (!publishable.length) {
    console.log('Nothing to publish; Firebase was not changed.')
    return
  }

  const hasBaseWrites = publishable.some(record => record.base)
  const touchedLanguages = [...new Set(publishable.flatMap(record => Object.keys(record.translations)))]
  const updates = buildUpdates(publishable, destination)
  const bytes = estimateBytes(updates)
  const chunks = bytes > publishBatchBytes ? chunkUpdates(updates, publishBatchBytes, destination) : [updates]

  console.log(`Publish target: ${destination.basePath} + ${destination.translationsPath}`)
  console.log(`Reviewed draft: ${draftPath} (${publishable.length} records; ${Object.keys(updates).length} metadata writes, about ${(bytes / 1_000_000).toFixed(2)} MB)`)
  console.log(chunks.length > 1
    ? `Writes are split into ${chunks.length} batches (limit ${env.PUBLISH_BATCH_MB} MB; translations first, base last). Re-running the publish is safe if one fails.`
    : 'Writes go out in a single atomic update.')
  console.log(`Version markers to bump: ${hasBaseWrites ? 'versions/base' : 'none'}${touchedLanguages.length ? `, ${touchedLanguages.map(lang => `versions/${lang}`).join(', ')}` : ''}`)

  if (options.dryRun) {
    for (const record of publishable) {
      console.log(`[DRY_RUN] ${record.kind}: ${record.collectionKey}/${record.zip}; base=${Boolean(record.base)}, langs=${Object.keys(record.translations).join(',') || 'none'}`)
    }
    console.log('DRY_RUN complete; Firebase was not changed.')
    return
  }

  if (options.interactive) {
    const confirmed = await confirmPublish(label, publishable.length, `PUBLISH ${label}`)
    if (!confirmed) {
      console.log('Publish cancelled; Firebase was not changed.')
      return
    }
  } else if (!options.confirm) {
    throw new Error('Publishing writes to Firebase. Use --confirm, --interactive, or --dry-run.')
  }

  for (const [index, chunk] of chunks.entries()) {
    await db.ref().update(chunk)
    if (chunks.length > 1) console.log(`Wrote batch ${index + 1}/${chunks.length}`)
  }
  if (hasBaseWrites) await bumpVersion(db, destination.metaVersionPath)
  for (const language of touchedLanguages) {
    await bumpVersion(db, destination.langVersionPath(language))
  }
  console.log(`Published ${publishable.length} reviewed records to ${label}.`)
  await recordPublication(draft)
}

async function archiveDraft(label) {
  const archived = archivePath(draftPath, label)
  await mkdir(dirname(archived), { recursive: true })
  await rename(draftPath, archived)
  return archived
}

async function recordPublication(draft) {
  try {
    draft.publishedTo = { ...draft.publishedTo, [options.target]: new Date().toISOString() }
    await writeJsonAtomically(draftPath, draft)
    if (options.target === 'production') {
      console.log(`Draft archived as ${await archiveDraft('published')}`)
    }
  } catch (err) {
    console.warn(`Published, but the draft could not be updated or archived: ${err.message}`)
  }
}

async function runReport() {
  let draft
  try {
    draft = JSON.parse(await readFile(draftPath, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`No draft to report on at ${draftPath}. Generate one first.`)
    throw err
  }
  if (!draft || draft.formatVersion !== 3 || !Array.isArray(draft.records) || !Array.isArray(draft.failures)) {
    throw new Error('The draft is not a formatVersion 3 draft; generate it again.')
  }

  const analysis = analyzeDraft(draft, { sampleSize: options.sample ?? 30 })
  console.log(renderConsole(analysis))

  const previewRoot = process.env.PREVIEW_ROOT ? resolve(process.env.PREVIEW_ROOT) : ''
  const previews = new Map()
  if (previewRoot) {
    const shown = [...analysis.recordFlags.slice(0, MAX_FLAGGED_TILES).map(item => item.record), ...analysis.sample]
    for (const record of shown) {
      const file = join(previewRoot, record.collectionTitle, record.zip.replace(/\.zip$/i, '.webp'))
      if (!existsSync(file)) continue
      const thumbnail = await sharp(file).resize({ height: 240, withoutEnlargement: true }).webp({ quality: 70 }).toBuffer()
      previews.set(record, `data:image/webp;base64,${thumbnail.toString('base64')}`)
    }
  }
  const previewUrl = record => previews.get(record) ?? null
  const reportDir = join(outputDir, options.target, 'report')
  const csvPath = join(reportDir, 'report.csv')
  const htmlPath = join(reportDir, 'report.html')
  await mkdir(reportDir, { recursive: true })
  await writeFile(csvPath, renderCsv(analysis), 'utf8')
  await writeFile(htmlPath, renderHtml(analysis, { previewUrl }), 'utf8')

  console.log(`\nCSV (open with Excel): ${csvPath}`)
  console.log(`HTML contact sheet:   ${htmlPath}`)
  if (!previewRoot) console.log('Set PREVIEW_ROOT to the templates_thumbnail_pack folder to show previews in the HTML.')
  if (analysis.problems.length > 0) process.exitCode = 1
}

async function runCheck() {
  assertRequiredConfig({
    FIREBASE_SERVICE_ACCOUNT: env.FIREBASE_SERVICE_ACCOUNT,
    FIREBASE_DB_URL: env.FIREBASE_DB_URL,
  })
  const { db } = await initializeFirebase()
  const categories = await readTreeCategories(db, target.treePath)
  const base = (await db.ref(target.basePath).once('value')).val() || {}
  const translations = (await db.ref(target.translationsPath).once('value')).val() || {}
  const result = checkConsistency({ categories, base, translations, languages })

  console.log(`Checked ${options.target.toUpperCase()}: ${result.templates} templates in ${target.treePath}, ${result.entries} metadata records in ${target.basePath}`)
  console.log(`Orphaned metadata (no longer matches the tree): ${result.orphans.length}`)
  printList(result.orphans.map(item => `${item.categoryKey}/${item.entryKey}: ${item.reason}`))
  console.log(`Templates without metadata: ${result.missing.length}`)
  printList(result.missing.map(item => `${item.category}/${item.zip}`))
  console.log('Translation coverage:')
  for (const [language, entry] of Object.entries(result.coverage)) {
    console.log(`  ${language}: ${entry.have}/${entry.total}`)
  }
  if (result.orphans.length > 0) process.exitCode = 1
}

async function bumpVersion(db, path) {
  const result = await db.ref(path).transaction(current => {
    if (current === null) return 1
    const value = Number(current)
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Invalid version marker at ${path}: expected a non-negative integer.`)
    }
    return value + 1
  })
  if (!result.committed) throw new Error(`Could not increment version marker: ${path}`)
}

async function confirmPublish(targetLabel, recordCount, expected) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Interactive publish requires a terminal. Use --dry-run or --confirm for non-interactive publishing.')
  }
  const { createInterface } = await import('node:readline/promises')
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log(`\n${targetLabel}: publishing ${recordCount} reviewed records. Existing values at matching keys will be replaced.`)
    return (await terminal.question(`Type "${expected}" to continue: `)).trim() === expected
  } finally {
    terminal.close()
  }
}

async function writeJsonAtomically(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const tempPath = `${path}.tmp`
  await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(tempPath, path)
}

async function closeFirebase() {
  await Promise.allSettled(getApps().map(app => deleteApp(app)))
}

main()
  .catch(err => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(closeFirebase)
