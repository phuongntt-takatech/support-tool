import { readFile } from 'node:fs/promises'

/** The file wins for these: an old key saved in Windows would otherwise hide the one in .env. */
const FILE_FIRST = ['GEMINI_API_KEY']

export async function loadEnvFile(path, env = process.env) {
  let contents
  try {
    contents = await readFile(path, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return
    throw err
  }

  for (const [index, rawLine] of contents.replace(/^﻿/, '').split(/\r?\n/).entries()) {
    let line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('export ')) line = line.slice(7).trim()
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match) throw new Error(`Invalid .env entry on line ${index + 1}`)

    const [, key] = match
    let value = match[2].trim()
    const quote = value[0]
    if (quote === '"' || quote === "'") {
      if (value.at(-1) !== quote) throw new Error(`Unclosed quote in .env on line ${index + 1}`)
      value = value.slice(1, -1)
      if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r')
    } else {
      value = value.replace(/\s+#.*$/, '').trim()
    }
    if (env[key] === undefined || (value && FILE_FIRST.includes(key))) env[key] = value
  }
}
