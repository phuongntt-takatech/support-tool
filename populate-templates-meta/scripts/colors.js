#!/usr/bin/env node

import { readdir, readFile, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { colorClustersFromWebp, colorCoverageFromWebp, selectColors } from '../lib/colors.js'

async function collectImages(path) {
  const info = await stat(path)
  if (!info.isDirectory()) return [path]
  const found = []
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) found.push(...await collectImages(child))
    else if (extname(entry.name).toLowerCase() === '.webp') found.push(child)
  }
  return found
}

const inputs = process.argv.slice(2)
if (!inputs.length) {
  console.error('Usage: npm run colors -- <file.webp|folder>...')
  process.exit(1)
}

for (const input of inputs) {
  for (const file of await collectImages(input)) {
    const buffer = await readFile(file)
    const coverage = await colorCoverageFromWebp(buffer)
    const detail = coverage.map(entry => `${entry.name} ${Math.round(entry.share * 100)}%`).join(', ')
    const clusters = (await colorClustersFromWebp(buffer))
      .map(cluster => `${cluster.name}(${cluster.rgb.join(',')}) ${Math.round(cluster.share * 100)}%`)
      .join('  ')
    console.log(`${file}\n  -> ${JSON.stringify(selectColors(coverage))}  (${detail})\n     ${clusters}`)
  }
}
