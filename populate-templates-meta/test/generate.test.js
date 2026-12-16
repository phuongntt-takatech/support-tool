import test from 'node:test'
import assert from 'node:assert/strict'
import AdmZip from 'adm-zip'
import sharp from 'sharp'
import { createDraftRecord, generateOne, translationsTreeHas } from '../lib/generate.js'
import { PROMPT_VERSION, SCHEMA_VERSION } from '../lib/schema.js'

const NOW = () => new Date('2026-10-22T10:00:00.000Z')

async function whitePreview() {
  return sharp({ create: { width: 64, height: 96, channels: 3, background: '#ffffff' } }).webp({ lossless: true }).toBuffer()
}

function design(overrides = {}) {
  return {
    info: { widthWeigth: 2, heightWeigth: 3 },
    layers: [
      { type: 'Text', text: 'HAPPY BIRTHDAY', textSize: 64, matrix: [2, 0, 0, 0, 2, 0, 0, 0, 1] },
      { type: 'Text', text: 'www.mysite.com', textSize: 64, matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    ],
    ...overrides,
  }
}

async function bucketWith({ json = design(), preview, extra = [] } = {}) {
  const zip = new AdmZip()
  if (json) zip.addFile('design.json', Buffer.from(JSON.stringify(json)))
  if (preview !== null) zip.addFile('preview.webp', preview ?? await whitePreview())
  for (const [name, data] of extra) zip.addFile(name, data)
  const requested = []
  return {
    requested,
    bucket: {
      file: path => {
        requested.push(path)
        return { download: async () => [zip.toBuffer()] }
      },
    },
  }
}

const AI_RESPONSE = {
  displayName: 'Festive Party',
  styles: ['playful'],
  tags: ['birthday', 'party', 'kids', 'invitation', 'fun', 'event'],
  searchContent: [{ id: 1, display: 'Happy Birthday' }],
  translations: {
    es: { displayName: 'Fiesta', category: 'Cumpleaños', tags: ['fiesta'], searchContent: ['Feliz Cumpleaños'] },
  },
}

function fakeGemini({ vision = AI_RESPONSE, text = {}, failText = false } = {}) {
  const requests = []
  return {
    requests,
    generateJson: async request => {
      requests.push(request)
      const isVision = request.parts.some(part => part.inlineData)
      if (!isVision && failText) throw new Error('text call failed')
      return { json: isVision ? vision : text, model: isVision ? 'vision-model' : 'text-model' }
    },
  }
}

test('generateOne builds the base record from the zip, the colours and the AI answer', async () => {
  const { bucket, requested } = await bucketWith()
  const gemini = fakeGemini()
  const result = await generateOne({ gemini, bucket, folder: 'Birthday', zipName: 't.zip', languages: ['es'], now: NOW })

  assert.deepEqual(requested, ['poster-maker/templates/Birthday/t.zip'])
  assert.deepEqual(result.base, {
    zip: 't.zip',
    displayName: 'Festive Party',
    category: 'Birthday',
    colors: ['white'],
    styles: ['playful'],
    orientation: 'portrait',
    tags: ['party', 'kids', 'invitation', 'fun', 'event'],
    searchContent: ['Happy Birthday'],
    schemaVersion: SCHEMA_VERSION,
    generatedAt: '2026-10-22T10:00:00.000Z',
  })
  assert.deepEqual(Object.keys(result.translations), ['es'])
  assert.deepEqual(result.diagnostics, {
    droppedLines: 1,
    invalidSearchContent: 0,
    displayFallbacks: 0,
    missingLanguages: [],
    supplemented: [],
    model: 'vision-model',
    promptVersion: PROMPT_VERSION,
  })
  assert.equal('model' in result.base, false)
  assert.equal('promptVersion' in result.base, false)
  assert.equal(gemini.requests.length, 1)
  assert.match(gemini.requests[0].parts[1].text, /Dominant colours: white\. Orientation: portrait\./)
  assert.match(gemini.requests[0].parts[1].text, /1\. \[size 128\] HAPPY BIRTHDAY/)
  assert.doesNotMatch(gemini.requests[0].parts[1].text, /mysite/)
})

test('languages the model skipped are translated in a second text-only call', async () => {
  const { bucket } = await bucketWith()
  const gemini = fakeGemini({
    text: { vi: { displayName: 'Tiệc', category: 'Sinh nhật', tags: ['tiệc'], searchContent: [] } },
  })
  const result = await generateOne({ gemini, bucket, folder: 'Birthday', zipName: 't.zip', languages: ['es', 'vi'], now: NOW })

  assert.deepEqual(Object.keys(result.translations), ['es', 'vi'])
  assert.deepEqual(result.diagnostics.supplemented, ['vi'])
  assert.deepEqual(result.diagnostics.missingLanguages, [])
  assert.equal(gemini.requests.length, 2)
  assert.equal(result.diagnostics.model, 'vision-model')
})

test('a failed supplement keeps the record and lists what is still missing', async t => {
  t.mock.method(console, 'warn', () => {})
  const { bucket } = await bucketWith()
  const gemini = fakeGemini({ failText: true })
  const result = await generateOne({ gemini, bucket, folder: 'Birthday', zipName: 't.zip', languages: ['es', 'vi'], now: NOW })

  assert.deepEqual(Object.keys(result.translations), ['es'])
  assert.deepEqual(result.diagnostics.missingLanguages, ['vi'])
  assert.deepEqual(result.diagnostics.supplemented, [])
  assert.equal(console.warn.mock.callCount(), 1)
})

test('a template whose orientation cannot be determined fails', async () => {
  const { bucket } = await bucketWith({ json: design({ info: undefined }) })
  await assert.rejects(
    generateOne({ gemini: fakeGemini(), bucket, folder: 'Birthday', zipName: 't.zip', languages: [], now: NOW }),
    /orientation/,
  )
})

test('a zip without JSON or preview fails', async () => {
  const noJson = await bucketWith({ json: null })
  await assert.rejects(generateOne({ gemini: fakeGemini(), bucket: noJson.bucket, folder: 'B', zipName: 't.zip', languages: [] }), /no JSON in zip/)
  const noPreview = await bucketWith({ preview: null })
  await assert.rejects(generateOne({ gemini: fakeGemini(), bucket: noPreview.bucket, folder: 'B', zipName: 't.zip', languages: [] }), /no preview\.webp in zip/)
})

test('any webp inside the zip is used when there is no preview.webp', async () => {
  const { bucket } = await bucketWith({ preview: null, extra: [['cover.webp', await whitePreview()]] })
  const result = await generateOne({ gemini: fakeGemini(), bucket, folder: 'B', zipName: 't.zip', languages: [], now: NOW })
  assert.deepEqual(result.base.colors, ['white'])
})

test('translationsTreeHas looks up language, category and zip', () => {
  const tree = { es: { Wedding: { a_zip: { displayName: 'x' } } } }
  assert.equal(translationsTreeHas(tree, 'es', 'Wedding', 'a_zip'), true)
  assert.equal(translationsTreeHas(tree, 'vi', 'Wedding', 'a_zip'), false)
  assert.equal(translationsTreeHas(tree, 'es', 'Wedding', 'b_zip'), false)
  assert.equal(translationsTreeHas(undefined, 'es', 'Wedding', 'a_zip'), false)
})

function context(overrides = {}) {
  return {
    gemini: fakeGemini(),
    languages: ['es'],
    force: false,
    translationsTree: {},
    collectionKey: 'Birthday',
    collectionTitle: 'Birthday',
    zipName: 'My.Design.zip',
    baseEntry: null,
    ...overrides,
  }
}

test('a template without metadata becomes a generate record keyed by the encoded zip name', async () => {
  const { bucket } = await bucketWith()
  const record = await createDraftRecord(context({ bucket }))
  assert.equal(record.kind, 'generate')
  assert.equal(record.collectionKey, 'Birthday')
  assert.equal(record.zip, 'My.Design.zip')
  assert.equal(record.encodedZip, 'My_Design_zip')
  assert.equal(record.base.zip, 'My.Design.zip')
  assert.equal('removeLegacy' in record, false)
})

test('a template that already has base metadata and every language is skipped', async () => {
  const baseEntry = { encodedKey: 'My_Design_zip', value: { zip: 'My.Design.zip', displayName: 'X', tags: [], searchContent: [] } }
  const translationsTree = { es: { Birthday: { My_Design_zip: { displayName: 'x' } } } }
  const gemini = fakeGemini()
  assert.equal(await createDraftRecord(context({ baseEntry, translationsTree, gemini })), null)
  assert.equal(gemini.requests.length, 0)
})

test('existing base metadata with missing languages becomes a patch with only those languages', async () => {
  const baseEntry = {
    encodedKey: 'older_key',
    value: { zip: 'My.Design.zip', displayName: 'Party', tags: ['party'], searchContent: ['Happy Birthday'] },
  }
  const translationsTree = { es: { Birthday: { older_key: { displayName: 'Fiesta' } } } }
  const gemini = fakeGemini({
    text: { vi: { displayName: 'Tiệc', category: 'Sinh nhật', tags: [], searchContent: [] } },
  })
  const record = await createDraftRecord(context({ baseEntry, translationsTree, gemini, languages: ['es', 'vi'] }))

  assert.equal(record.kind, 'patch')
  assert.equal(record.encodedZip, 'older_key')
  assert.equal('base' in record, false)
  assert.deepEqual(Object.keys(record.translations), ['vi'])
  const sent = JSON.parse(gemini.requests[0].parts[0].text)
  assert.equal(sent.category, 'Birthday')
  assert.equal(sent.displayName, 'Party')
})

test('a patch needs a display name and at least one usable translation', async () => {
  const noName = { encodedKey: 'k', value: { zip: 'z', tags: [] } }
  await assert.rejects(createDraftRecord(context({ baseEntry: noName })), /missing displayName/)

  const named = { encodedKey: 'k', value: { zip: 'z', displayName: 'Party' } }
  await assert.rejects(
    createDraftRecord(context({ baseEntry: named, gemini: fakeGemini({ text: {} }) })),
    /no usable language \(es\)/,
  )
})

test('--force regenerates even when metadata exists and keeps the existing key', async () => {
  const { bucket } = await bucketWith()
  const baseEntry = { encodedKey: 'older_key', value: { zip: 'My.Design.zip', displayName: 'Old' } }
  const record = await createDraftRecord(context({ bucket, baseEntry, force: true }))
  assert.equal(record.kind, 'generate')
  assert.equal(record.encodedZip, 'older_key')
  assert.equal(record.base.displayName, 'Festive Party')
})

test('failures carry the template context for the draft', async () => {
  const { bucket } = await bucketWith({ json: null })
  await assert.rejects(createDraftRecord(context({ bucket })), error => {
    assert.deepEqual(error.templateContext, { collectionKey: 'Birthday', collectionTitle: 'Birthday', zipName: 'My.Design.zip' })
    return true
  })
})
