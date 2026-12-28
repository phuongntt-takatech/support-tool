import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyLayers, findProtected } from '../lib/translate/classify.js'

const classify = (...texts) => classifyLayers(texts.map((text, index) => ({ id: `Text_${index}`, fontName: '', text })))
const one = text => classify(text)[0]
const reasons = (...texts) => classify(...texts).map(layer => layer.reason)

test('numbers, symbols and blank text are kept', () => {
  assert.equal(one(' \n ').reason, 'empty')
  for (const text of ['70%', '24.11.2026', '$1,500.00', '|', '10:00', '15:00 ~ 21:00', '____']) assert.equal(one(text).reason, 'symbols', text)
})

test('a layer with only contact details is kept', () => {
  for (const text of ['www.yourweb.com', 'musicparty.com', 'yourmail@mail.com', '+123 456 789', '(123)098 9855', '@yourstudio', 'w w w . y o u r t e a m . c o m']) {
    assert.equal(one(text).reason, 'contact', text)
  }
})

test('contact details inside a sentence are protected and the rest is translated', () => {
  const layer = one('CALL US: 609-791-3583 or www.yourweb.com')
  assert.equal(layer.action, 'translate')
  assert.deepEqual(layer.protectedParts, ['609-791-3583', 'www.yourweb.com'])
  assert.deepEqual(findProtected('E: INFO@YOURSITE.COM\nT:+1708 123-457'), ['INFO@YOURSITE.COM', '+1708 123-457'])
})

test('dates and prices are not taken for phone numbers', () => {
  for (const text of ['SATURDAY DECEMBER 31  2026', '09. 12. 2026 Grand Hotel', 'DATE 3 09 2030', 'Ngày 12/9/2026', 'ONLY $2,300,000 NOW', 'ST 12345']) {
    assert.deepEqual(findProtected(text), [], text)
  }
})

test('Lorem ipsum is kept when it makes up at least half of the words', () => {
  for (const text of ['Lorem ipsum dolor sit amet', 'LOPREM', 'DOLOR SIT']) {
    assert.equal(one(text).reason, 'lorem', text)
    assert.deepEqual(one(text).flags, [], text)
  }
  assert.deepEqual([one('DJ LOREM').reason, one('DJ LOREM').flags], ['lorem', ['mixed-lorem']])
  assert.deepEqual([one('LOREM IPSUM YOUR TEXT HERE').action, one('LOREM IPSUM YOUR TEXT HERE').flags], ['translate', ['mixed-lorem']])
  assert.equal(one('Please sit and do it').action, 'translate')
})

test('a word torn across layers is kept', () => {
  assert.deepEqual(reasons('S U', 'M M', 'E R', 'Party'), ['split-word', 'split-word', 'split-word', ''])
  assert.deepEqual(reasons('Festa', 'J', 'U', 'N', 'I', 'A', 'N'), ['', ...Array(6).fill('split-word')])
  assert.deepEqual(reasons('TROP', 'ICAL', 'Photo', 'graphy'), Array(4).fill('split-word'))
})

test('whole words on separate layers are translated', () => {
  assert.deepEqual(reasons('HAPPY', 'BIRTHDAY'), ['', ''])
  assert.deepEqual(reasons('UP', 'TO', '50%', 'OFF'), ['', '', 'symbols', ''])
})

test('a spaced out word in one layer is translated', () => {
  assert.deepEqual([one('S A L E  O F F').action, one('S A L E  O F F').labels], ['translate', ['spaced']])
  assert.deepEqual(one('A P R I L').labels, ['datetime', 'spaced'])
})

test('text stacked one character per line is labelled', () => {
  assert.deepEqual(one('P\na\nr\nt\ny').labels, ['vertical'])
  assert.deepEqual(one('新\n年\n快\n乐').labels, ['vertical'])
  assert.deepEqual(one('NEW\nYEAR').labels, [])
})

test('decorative single letters and lone ordinal endings are kept and flagged', () => {
  assert.deepEqual(reasons('NEW YEAR', 'I', 'I'), ['', 'single-letter', 'single-letter'])
  assert.deepEqual([one('TH').reason, one('TH').flags], ['ordinal', ['ordinal']])
  assert.equal(one('한').action, 'translate')
})

test('text with date or time words is labelled', () => {
  for (const text of ['8 PM', '25 DEC', 'PM', 'MAY', 'Friday, December 25th', '20 MAY, AT 5.00 PM', "6 O'CLOCK", '10 : pm', '17h30', '晚上 8 点 2月17日']) {
    assert.ok(one(text).labels.includes('datetime'), text)
  }
  for (const text of ['MAY YOUR DAY BE BRIGHT', 'Sun care', 'SUPERMARCHE', '50% OFF', 'Amanda']) {
    assert.ok(!one(text).labels.includes('datetime'), text)
  }
})

test('line count ignores blank lines around the text', () => {
  assert.equal(one('A sale\nfor you\n\n').lines, 2)
})
