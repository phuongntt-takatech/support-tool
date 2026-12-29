import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadEnvFile } from '../lib/env.js'

async function withEnvFile(contents, run) {
  const dir = await mkdtemp(join(tmpdir(), 'env-test-'))
  try {
    const path = join(dir, '.env')
    await writeFile(path, contents, 'utf8')
    return await run(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('loadEnvFile parses comments, export, quotes and inline comments', async () => {
  const env = {}
  await withEnvFile(
    '﻿# comment\nA=1\nexport B = two # trailing\nC="line\\nbreak"\nD=\'single # kept\'\n\nE=\n',
    path => loadEnvFile(path, env),
  )
  assert.deepEqual(env, { A: '1', B: 'two', C: 'line\nbreak', D: 'single # kept', E: '' })
})

test('loadEnvFile never overrides variables that are already set', async () => {
  const env = { A: 'from-process' }
  await withEnvFile('A=from-file\nB=new\n', path => loadEnvFile(path, env))
  assert.deepEqual(env, { A: 'from-process', B: 'new' })
})

test('the Gemini key in the file wins over one saved in the system, unless it is empty', async () => {
  const env = { GEMINI_API_KEY: 'old' }
  await withEnvFile('GEMINI_API_KEY=\n', path => loadEnvFile(path, env))
  assert.equal(env.GEMINI_API_KEY, 'old')
  await withEnvFile('GEMINI_API_KEY=new\n', path => loadEnvFile(path, env))
  assert.equal(env.GEMINI_API_KEY, 'new')
})

test('loadEnvFile ignores a missing file', async () => {
  const env = {}
  await loadEnvFile(join(tmpdir(), 'definitely-missing-dir', '.env'), env)
  assert.deepEqual(env, {})
})

test('loadEnvFile rejects malformed lines and unclosed quotes with the line number', async () => {
  await withEnvFile('A=1\nnot valid\n', async path => {
    await assert.rejects(loadEnvFile(path, {}), /line 2/)
  })
  await withEnvFile('A="open\n', async path => {
    await assert.rejects(loadEnvFile(path, {}), /Unclosed quote.*line 1/)
  })
})
