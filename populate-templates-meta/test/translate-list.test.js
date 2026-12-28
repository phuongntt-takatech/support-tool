import test from 'node:test'
import assert from 'node:assert/strict'
import AdmZip from 'adm-zip'
import { classifyLayers } from '../lib/translate/classify.js'
import { renderListConsole, renderListCsv } from '../lib/translate/list.js'
import { readTemplateZip, textLayers } from '../lib/translate/template.js'

const text = (name, value, fontName) => ({ type: 'Text', name, text: value, fontName })
const zipOf = files => {
  const zip = new AdmZip()
  for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.from(content))
  return zip.toBuffer()
}

test('textLayers reads text layers only and normalizes line endings', () => {
  assert.deepEqual(textLayers({ layers: [{ type: 'Image', name: 'Image_1' }, text('Text_1', 'A\r\nB', 'BEBAS.ttf'), text('Text_2', 'C')] }), [
    { id: 'Text_1', fontName: 'BEBAS.ttf', text: 'A\nB' },
    { id: 'Text_2', fontName: '', text: 'C' },
  ])
})

test('textLayers rejects names that cannot identify a layer', () => {
  assert.throws(() => textLayers({}), /no layers/)
  assert.throws(() => textLayers({ layers: [text('', 'A')] }), /no name/)
  assert.throws(() => textLayers({ layers: [text('Text_1', 'A'), text('Text_1', 'B')] }), /duplicate/)
  assert.throws(() => textLayers({ layers: [text('Text.1', 'A')] }), /Firebase key/)
})

test('readTemplateZip returns the layers and the preview', () => {
  const template = readTemplateZip(zipOf({ 'a/design.json': JSON.stringify({ layers: [text('Text_1', 'Hi')] }), 'a/x.webp': 'x', 'a/preview.webp': 'p' }))
  assert.equal(template.layers.length, 1)
  assert.equal(template.preview.toString(), 'p')
  assert.throws(() => readTemplateZip(zipOf({ 'preview.webp': 'p' })), /no JSON/)
})

const templates = [{
  category: 'New Year',
  zip: 'a.zip',
  layers: classifyLayers([
    { id: 'Text_1', fontName: 'BEBAS.ttf', text: 'NEW "YEAR",\nparty' },
    { id: 'Text_2', fontName: '', text: '+123 456 789' },
  ]),
}]

test('the CSV quotes text and never starts a cell with a formula character', () => {
  const csv = renderListCsv(templates)
  assert.ok(csv.startsWith('\uFEFFCategory,'))
  assert.ok(csv.includes('"NEW ""YEAR"",\nparty"'))
  assert.ok(csv.includes("'+123 456 789"))
})

test('the console summary separates translated and kept text', () => {
  const output = renderListConsole(templates)
  assert.match(output, /Dịch: 1 layer\. Giữ nguyên: 1 layer\./)
  assert.ok(output.indexOf('NEW "YEAR", / party') < output.indexOf('CHỮ GIỮ NGUYÊN'))
  assert.ok(output.indexOf('+123 456 789') > output.indexOf('CHỮ GIỮ NGUYÊN'))
})
