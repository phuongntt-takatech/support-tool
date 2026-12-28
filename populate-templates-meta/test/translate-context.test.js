import test from 'node:test'
import assert from 'node:assert/strict'
import datetime from '../lib/translate/data/datetime.json' with { type: 'json' }
import glossary from '../lib/translate/data/glossary.json' with { type: 'json' }
import names from '../lib/translate/data/names.json' with { type: 'json' }
import { classifyLayers } from '../lib/translate/classify.js'
import { buildContext, languageRules, layersFor, matchGlossary } from '../lib/translate/context.js'
import { findMonths, findTimes, findWeekdays, formatTime } from '../lib/translate/datetime.js'
import { graphemes, LANGUAGE_CODES, LANGUAGE_GROUPS } from '../lib/translate/languages.js'

const show = (text, language) => findTimes(text).times.map(time => formatTime(time, datetime.languages[language]).text)
const context = (...texts) => buildContext({
  category: 'Test', zip: 'a.zip', layers: classifyLayers(texts.map((text, index) => ({ id: `Text_${index}`, fontName: '', text }))),
})

test('the approved tables cover all 43 languages', () => {
  assert.equal(LANGUAGE_CODES.length, 43)
  assert.deepEqual(LANGUAGE_GROUPS.map(group => group.length), [15, 14, 14])
  const expected = [...LANGUAGE_CODES].sort()
  assert.deepEqual(Object.keys(datetime.languages).sort(), expected)
  assert.deepEqual(Object.keys(names.languages).sort(), expected)
  for (const { translations } of [...glossary.keepTerms, ...glossary.terms]) assert.deepEqual(Object.keys(translations).sort(), expected)
})

test('times follow the clock of each language', () => {
  assert.deepEqual(['de', 'th', 'vi', 'am', 'sw', 'ko'].map(language => show('8 PM', language)[0]),
    ['20 Uhr', '20:00 น.', '8 giờ tối', 'ከምሽቱ 2 ሰዓት', 'saa 2 usiku', '오후 8시'])
  assert.deepEqual([show('12 AM', 'pl')[0], show('12 PM', 'pl')[0], show('7:30 PM', 'fr')[0]], ['00:00', '12:00', '19 h 30'])
})

test('times are found in every way the templates write them', () => {
  const hours = text => findTimes(text).times.map(time => `${time.hour}:${time.minute}`)
  const cases = {
    '06p.m': ['18:00'], '09.00 PM': ['21:00'], '6:00 p.m.': ['18:00'], '10 : 00 PM': ['22:00'], '20.00PM': ['20:00'],
    '7:30 PM - 11:00 PM': ['19:30', '23:00'], '2:00 - 7:00 PM': ['14:00', '19:00'], '09 to 12 PM': ['9:00', '12:00'], '10 - 2 AM': ['22:00', '2:00'],
    "AT 3'CLOCK IN THE AFTERNOON": ['15:00'], '오후 8시': ['20:00'], '晚上 8:00': ['20:00'], '18 : 00H': ['18:00'], '17h30': ['17:30'],
    'Sat 12. 06p.m': ['18:00'], '09. 12. 2026': [], '24.11.2026': [], '20 MAY': [], '10 amazing gifts': [], '50% OFF': [],
  }
  for (const [text, expected] of Object.entries(cases)) assert.deepEqual(hours(text), expected, text)
})

test('months and weekdays are recognized', () => {
  assert.deepEqual(findMonths('Friday, December 25th / 2월 17일 / Sept 3 / March'), [12, 9, 3, 2])
  assert.deepEqual(findWeekdays('SAT 12, Friday, 9월 21일 (일)'), [5, 4, 6])
  assert.deepEqual(findMonths('Decorate the market'), [])
})

test('glossary terms are matched across layers', () => {
  const found = matchGlossary([{ text: 'UP TO' }, { text: '50%' }, { text: 'OFF' }]).map(term => term.en)
  assert.ok(found.includes('UP TO {n}% OFF') && found.includes('OFF'))
  assert.deepEqual(matchGlossary([{ text: 'Offline' }]).map(term => term.en), [])
})

test('a lone PM becomes the part of the day, except where hours are counted differently', () => {
  const template = context('10:00', 'PM', 'Party')
  assert.equal(languageRules(template, 'vi', ['Text_1']).times.Text_1[0], 'đêm')
  assert.match(languageRules(template, 'de', ['Text_1']).times.Text_1[0], /10 PM/)
  assert.deepEqual(layersFor(template, 'am').map(layer => layer.id), ['Text_2'])
  assert.deepEqual(layersFor(template, 'de').map(layer => layer.id), ['Text_1', 'Text_2'])
})

test('stacked text is joined before it is sent', () => {
  assert.deepEqual([context('P\na\nr\nt\ny').layers[0].text, context('P\na\nr\nt\ny').layers[0].stacked], ['Party', true])
  assert.deepEqual(graphemes('पार्टी', 'hi').length, 2)
})

test('sensitive topics are reported', () => {
  assert.deepEqual(context('ST MICHEAL CHURCH').sensitive, ['church'])
  assert.deepEqual(context('Good food').sensitive, [])
})
