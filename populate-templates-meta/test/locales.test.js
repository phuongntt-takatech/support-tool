import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_LANGUAGES,
  fromAndroidCode,
  isSupportedLanguage,
  languageName,
  parseLanguageList,
  toAndroidCode,
} from '../lib/locales.js'

test('default languages are the 18 agreed tags, English excluded', () => {
  assert.equal(DEFAULT_LANGUAGES.length, 18)
  assert.equal(new Set(DEFAULT_LANGUAGES).size, 18)
  assert.ok(!DEFAULT_LANGUAGES.includes('en'))
  assert.deepEqual(
    [...DEFAULT_LANGUAGES].sort(),
    ['am', 'ar', 'bn', 'de', 'es', 'fa', 'fr', 'hi', 'id', 'ja', 'ko', 'ms', 'pt-BR', 'ru', 'tr', 'uk', 'vi', 'zh-Hans'],
  )
})

test('every tag maps to an Android code and back', () => {
  for (const tag of DEFAULT_LANGUAGES) {
    const android = toAndroidCode(tag)
    assert.ok(android, tag)
    assert.equal(fromAndroidCode(android), tag)
  }
})

test('renamed codes use the agreed Firebase tags', () => {
  assert.equal(toAndroidCode('id'), 'in')
  assert.equal(toAndroidCode('pt-BR'), 'pt')
  assert.equal(toAndroidCode('zh-Hans'), 'zh')
})

test('Android resolves legacy and regional codes to a Firebase tag', () => {
  assert.equal(fromAndroidCode('in'), 'id')
  assert.equal(fromAndroidCode('id'), 'id')
  assert.equal(fromAndroidCode('in_ID'), 'id')
  assert.equal(fromAndroidCode('pt'), 'pt-BR')
  assert.equal(fromAndroidCode('pt-PT'), 'pt-BR')
  assert.equal(fromAndroidCode('zh'), 'zh-Hans')
  assert.equal(fromAndroidCode('zh-CN'), 'zh-Hans')
  assert.equal(fromAndroidCode('zh-Hans-CN'), 'zh-Hans')
  assert.equal(fromAndroidCode('ES-mx'), 'es')
  assert.equal(fromAndroidCode(' vi '), 'vi')
})

test('unsupported codes resolve to null', () => {
  for (const code of ['en', 'xx', 'zh-TW', 'zh-HK', 'zh-Hant', 'iw', 'he', '', '   ', null, undefined, 42]) {
    assert.equal(fromAndroidCode(code), null, String(code))
  }
})

test('language names carry the agreed variants', () => {
  assert.match(languageName('es'), /Latin American/)
  assert.match(languageName('pt-BR'), /Brazilian/)
  assert.match(languageName('zh-Hans'), /Simplified/)
  assert.match(languageName('ar'), /Modern Standard/)
  assert.equal(languageName('en'), undefined)
  assert.ok(isSupportedLanguage('vi'))
  assert.ok(!isSupportedLanguage('in'))
})

test('parseLanguageList falls back to defaults, supports none, validates and dedupes', () => {
  assert.deepEqual(parseLanguageList(undefined), DEFAULT_LANGUAGES)
  assert.deepEqual(parseLanguageList('  '), DEFAULT_LANGUAGES)
  assert.notEqual(parseLanguageList(''), DEFAULT_LANGUAGES)
  assert.deepEqual(parseLanguageList('none'), [])
  assert.deepEqual(parseLanguageList('NONE'), [])
  assert.deepEqual(parseLanguageList(' vi , ja ,, vi'), ['vi', 'ja'])
  assert.throws(() => parseLanguageList('vi,xx'), /Unsupported language "xx"/)
  assert.throws(() => parseLanguageList('en'), /Unsupported language "en"/)
  assert.throws(() => parseLanguageList('in'), /Unsupported language "in"/)
})
