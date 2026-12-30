#!/usr/bin/env node

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnvFile } from '../lib/env.js'
import { createGemini, imagePart, readGeminiConfig, textPart } from '../lib/gemini.js'

const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..')

async function main() {
  await loadEnvFile(join(projectDir, '.env'))

  const args = process.argv.slice(2)
  const imagePath = args.find(arg => !arg.startsWith('--'))
  const config = readGeminiConfig(process.env, { useFallback: !args.includes('--no-fallback') })
  const gemini = createGemini({
    ...config,
    onEvent: event => console.log(event.type === 'retry'
    ? `[retry] ${event.model} (${event.reason}), waiting ${Math.round(event.waitMs / 1000)}s`
    : `[switch] ${event.from} -> ${event.to} (${event.reason})`),
  })

  console.log(`Models: ${config.models.join(' -> ')}  (requests per minute: ${config.rpm})`)
  if (!config.hasFallback) {
    console.warn('Warning: no fallback model configured; a run stops when the daily quota is reached.')
  }
  await gemini.validateModels()
  console.log('Model check passed.')

  if (!imagePath) {
    console.log('Pass a .webp path to also send one real request: npm run smoke:gemini -- <file.webp>')
    return
  }

  const result = await gemini.generateJson({
    parts: [
      imagePart(await readFile(imagePath), 'image/webp'),
      textPart('Describe this poster.'),
    ],
    systemInstruction: 'Reply with a JSON object {"summary": string of at most 12 words, "mainColors": string[]}.',
    maxOutputTokens: 512,
    temperature: 0.2,
  })
  console.log(`Answered by ${result.model} (finishReason=${result.finishReason})`)
  console.log(JSON.stringify(result.json, null, 2))
  console.log(JSON.stringify(gemini.stats(), null, 2))
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
