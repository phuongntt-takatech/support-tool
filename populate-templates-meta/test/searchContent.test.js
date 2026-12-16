import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveSearchContent, searchCandidatesFromTemplateJson, smartCase } from '../lib/searchContent.js'

function text(value, scale = 1, textSize = 64) {
  return { type: 'Text', text: value, textSize, matrix: [scale, 0, 0, 0, scale, 0, 0, 0, 1] }
}

function candidates(...values) {
  return searchCandidatesFromTemplateJson({ layers: values.map(value => text(value)) }).candidates.map(c => c.text)
}

test('only text layers become candidates, ordered by their on-screen size', () => {
  const json = {
    layers: [
      text('Small line', 0.4),
      { type: 'Image', text: 'ignored' },
      text('HAPPY BIRTHDAY', 2.1),
      text('Medium line', 1.05),
    ],
  }
  const { candidates: found, dropped } = searchCandidatesFromTemplateJson(json)
  assert.deepEqual(found.map(c => c.text), ['HAPPY BIRTHDAY', 'Medium line', 'Small line'])
  assert.equal(found[0].size, 134.4)
  assert.equal(dropped, 0)
})

test('size falls back gracefully without a matrix and ties keep the original order', () => {
  const json = { layers: [{ type: 'Text', text: 'First', textSize: 64 }, { type: 'Text', text: 'Second', textSize: 64 }, text('Third', 0.5)] }
  assert.deepEqual(searchCandidatesFromTemplateJson(json).candidates.map(c => c.text), ['First', 'Second', 'Third'])
  assert.equal(searchCandidatesFromTemplateJson({ layers: [{ type: 'Text', text: 'A line', textSize: 40 }] }).candidates[0].size, 40)
})

test('empty, short, numeric and symbol-only lines are skipped silently', () => {
  const json = { layers: ['', ' ', 'A', '24/7', '50%', '+1', '***', '--', '12/25/2026', '+84 912 345 678', 'Open now', 7].map(value => text(value)) }
  const result = searchCandidatesFromTemplateJson(json)
  assert.deepEqual(result.candidates.map(c => c.text), ['Open now'])
  assert.equal(result.dropped, 0)
})

test('multi-line text is collapsed and duplicates are ignoring case', () => {
  assert.deepEqual(candidates('Next\nopening\nin  town', 'NEXT OPENING IN TOWN', 'Grand\n Sale'), ['Next opening in town', 'Grand Sale'])
})

test('bullets, quotes and stray punctuation around a line are removed', () => {
  assert.deepEqual(
    candidates('- Deep Cleaning', '• Carpet Washing', '"Trusted Cleaning"', 'Clean Today,', 'Our Services:', '(Open Daily)', 'Quality Clean!'),
    ['Deep Cleaning', 'Carpet Washing', 'Trusted Cleaning', 'Clean Today', 'Our Services', 'Open Daily', 'Quality Clean!'],
  )
})

test('sentences and long lines never become candidates and are counted as dropped', () => {
  const result = searchCandidatesFromTemplateJson({
    layers: [
      'Window Cleaning',
      'We provide the perfect cleaning service',
      'Fully Trained And Insured Window Cleaners',
      'A'.repeat(41),
      'Grand Opening Sale Today',
      'Five words are still fine',
    ].map(value => text(value)),
  })
  assert.deepEqual(result.candidates.map(c => c.text), ['Window Cleaning', 'Grand Opening Sale Today', 'Five words are still fine'])
  assert.equal(result.dropped, 3)
})

test('the candidate list is capped', () => {
  const json = { layers: Array.from({ length: 30 }, (_, i) => text(`Line number ${i}`)) }
  assert.equal(searchCandidatesFromTemplateJson(json).candidates.length, 20)
  assert.equal(searchCandidatesFromTemplateJson(json, { maxItems: 5 }).candidates.length, 5)
})

test('topical text survives the placeholder filter', () => {
  assert.deepEqual(
    candidates('HAPPY BIRTHDAY', 'Save the Date', 'NEW YEAR 2026', '50% OFF', 'Grand Sale', '해피추석', '100 Years Anniversary', 'Mayday Mayday'),
    ['HAPPY BIRTHDAY', 'Save the Date', 'NEW YEAR 2026', '50% OFF', 'Grand Sale', '해피추석', '100 Years Anniversary', 'Mayday Mayday'],
  )
})

test('placeholders, contact details, dates and times are dropped and counted', () => {
  const placeholders = [
    'Lorem ipsum dolor sit amet',
    'PUT YOUR SLOGAN HERE',
    'Your Logo',
    'Contact info goes here',
    'COMPANY',
    'www.mysite.com',
    'https://example.org/shop',
    'hello@mail.com',
    'Call 0912 345 678',
    '(555) 123-4567',
    'MAY 10-15, 2026',
    '15 August',
    'Party on 12/25/2026',
    'OPEN AT 10:00 PM',
    '123 Washington DC, New York',
    '45 Park Avenue',
    'DEC',
    'Saturday',
  ]
  const result = searchCandidatesFromTemplateJson({ layers: [...placeholders, 'Real headline'].map(value => text(value)) })
  assert.deepEqual(result.candidates.map(c => c.text), ['Real headline'])
  assert.equal(result.dropped, placeholders.length)
})

test('smartCase fixes all-caps words but keeps acronyms and mixed case', () => {
  assert.equal(smartCase('HAPPY BIRTHDAY'), 'Happy Birthday')
  assert.equal(smartCase('DJ NIGHT'), 'DJ Night')
  assert.equal(smartCase('VIP PASS'), 'VIP Pass')
  assert.equal(smartCase('Save The Date'), 'Save The Date')
  assert.equal(smartCase('iPhone DEAL'), 'iPhone Deal')
  assert.equal(smartCase('50% OFF'), '50% Off')
  assert.equal(smartCase('T-SHIRT SALE'), 'T-shirt Sale')
  assert.equal(smartCase('PARTY 10PM'), 'Party 10PM')
  assert.equal(smartCase('해피추석 SALE'), '해피추석 Sale')
  assert.equal(smartCase('I A'), 'I A')
})

const LINES = [{ text: 'HAPPY BIRTHDAY' }, { text: 'DJ NIGHT' }, { text: 'Save the Date' }]

test('resolveSearchContent keeps the AI display when it only changes case or spacing', () => {
  const result = resolveSearchContent(
    [{ id: 1, display: 'Happy  Birthday' }, { id: 2, display: 'DJ Night' }],
    LINES,
  )
  assert.deepEqual(result, { values: ['Happy Birthday', 'DJ Night'], fallbackCount: 0, invalidCount: 0 })
})

test('resolveSearchContent falls back to the source line when the display changes the words', () => {
  const result = resolveSearchContent([{ id: 1, display: 'Wishing You A Great Day' }, { id: 2 }, 3], LINES)
  assert.deepEqual(result.values, ['Happy Birthday', 'DJ Night', 'Save the Date'])
  assert.equal(result.fallbackCount, 3)
  assert.equal(result.invalidCount, 0)
})

test('resolveSearchContent drops invented lines and bad ids', () => {
  const result = resolveSearchContent(
    [{ id: 9, display: 'Invented line' }, { id: 0 }, { id: 'x' }, null, 1.5, { display: 'Not on the poster' }, {}],
    LINES,
  )
  assert.deepEqual(result.values, [])
  assert.equal(result.invalidCount, 7)
})

test('resolveSearchContent accepts a plain string when it matches a line, and recovers from a bad id', () => {
  const result = resolveSearchContent(['happy birthday', 'nothing like it', { id: 99, display: 'Save The Date' }], LINES)
  assert.deepEqual(result.values, ['happy birthday', 'Save The Date'])
  assert.equal(result.invalidCount, 1)
})

test('resolveSearchContent removes duplicates and respects the limit', () => {
  const result = resolveSearchContent([1, { id: 1, display: 'happy birthday' }, 2, 3], LINES, { limit: 2 })
  assert.deepEqual(result.values, ['Happy Birthday', 'DJ Night'])
  assert.deepEqual(resolveSearchContent('not a list', LINES), { values: [], fallbackCount: 0, invalidCount: 0 })
})
