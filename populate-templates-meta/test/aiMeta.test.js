import test from 'node:test'
import assert from 'node:assert/strict'
import { buildRenameInstruction, buildSystemPrompt, buildUserText, generateAIMeta, requestRenames, translateExistingMeta } from '../lib/aiMeta.js'
import { STYLES } from '../lib/schema.js'

function fakeGemini(json) {
  const requests = []
  return {
    requests,
    generateJson: async request => {
      requests.push(request)
      return { json: typeof json === 'function' ? json(request) : json, model: 'm' }
    },
  }
}

const CANDIDATES = [
  { text: 'HAPPY BIRTHDAY', size: 135.6 },
  { text: 'DJ NIGHT', size: 68.4 },
  { text: 'Save the Date', size: 28.4 },
]
const PREVIEW = Buffer.from('preview')

test('the system prompt lists every style with its meaning and none of the retired ones', () => {
  const prompt = buildSystemPrompt({ category: 'Wedding', languages: [] })
  for (const style of STYLES) assert.match(prompt, new RegExp(`\\b${style}:`))
  for (const retired of ['brutalist', 'industrial', 'cute', 'classic']) {
    assert.doesNotMatch(prompt, new RegExp(`"${retired}"|\\b${retired}:`))
  }
  assert.doesNotMatch(prompt, /brutalist|industrial/)
  assert.match(prompt, /"Wedding"/)
  assert.doesNotMatch(prompt, /translations/)
})

test('the system prompt names each translation language and its variant', () => {
  const prompt = buildSystemPrompt({ category: 'Sale', languages: ['es', 'pt-BR', 'zh-Hans'] })
  assert.match(prompt, /"es":"Latin American Spanish"/)
  assert.match(prompt, /"pt-BR":"Brazilian Portuguese"/)
  assert.match(prompt, /"zh-Hans":"Simplified Chinese"/)
  assert.match(prompt, /do not force Title Case/)
})

test('the user text numbers the lines with their sizes, or says there are none', () => {
  assert.equal(
    buildUserText(CANDIDATES),
    'Text lines found on the poster, largest text first:\n1. [size 135.6] HAPPY BIRTHDAY\n2. [size 68.4] DJ NIGHT\n3. [size 28.4] Save the Date',
  )
  assert.match(buildUserText([]), /No text lines/)
})

const RESPONSE = {
  displayName: '  Festive   Birthday Bash ',
  styles: ['Playful', 'bold', 'playful', 'brutalist', 'modern'],
  tags: ['birthday', 'party', 'Birthday ', 'DJ night', 'kids', 'invitation', 'celebration', 'fun', 'event', 'bash', 'extra'],
  searchContent: [{ id: 1, display: 'Happy Birthday' }, { id: 2, display: 'DJ Night' }, { id: 7, display: 'Made up' }],
  translations: {
    es: { displayName: 'Fiesta de Cumpleaños', category: 'Cumpleaños', tags: ['cumpleaños', 'fiesta', 'Cumpleaños'], searchContent: ['Feliz Cumpleaños', 'Noche de DJ'] },
    vi: { displayName: '', category: 'Sinh nhật', tags: [], searchContent: [] },
    ja: { displayName: '誕生日パーティー', category: '誕生日', tags: ['誕生日', 'パーティー'], searchContent: [] },
    xx: { displayName: 'Not requested', category: '', tags: [], searchContent: [] },
  },
}

test('generateAIMeta cleans the answer and reports diagnostics', async () => {
  const gemini = fakeGemini(RESPONSE)
  const result = await generateAIMeta({
    gemini,
    previewBuffer: PREVIEW,
    candidates: CANDIDATES,
    droppedLines: 4,
    category: 'Birthday',
    languages: ['es', 'vi', 'ja', 'fr'],
  })

  assert.equal(result.model, 'm')
  assert.equal(result.displayName, 'Festive Birthday Bash')
  assert.deepEqual(result.styles, ['playful', 'bold'])
  assert.deepEqual(result.tags, ['party', 'DJ night', 'kids', 'invitation', 'celebration', 'fun', 'event', 'bash', 'extra'])
  assert.deepEqual(result.searchContent, ['Happy Birthday', 'DJ Night'])
  assert.deepEqual(Object.keys(result.translations), ['es', 'ja'])
  assert.deepEqual(result.translations.es, {
    displayName: 'Fiesta de Cumpleaños',
    category: 'Cumpleaños',
    tags: ['fiesta'],
    searchContent: ['Feliz Cumpleaños', 'Noche de DJ'],
  })
  assert.deepEqual(result.diagnostics, {
    droppedLines: 4,
    invalidSearchContent: 1,
    displayFallbacks: 0,
    missingLanguages: ['vi', 'fr'],
  })
})

test('translated searchContent returned as {id, display} objects is kept as plain strings', async () => {
  const gemini = fakeGemini({
    ...RESPONSE,
    translations: {
      es: {
        displayName: 'Fiesta',
        category: 'Cumpleaños',
        tags: ['fiesta'],
        searchContent: [{ id: 1, display: 'Feliz Cumpleaños' }, { id: 2, text: 'Noche de DJ' }, 'Guarda la fecha', { id: 4 }, null],
      },
    },
  })
  const result = await generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: CANDIDATES, category: 'Birthday', languages: ['es'] })
  assert.deepEqual(result.translations.es.searchContent, ['Feliz Cumpleaños', 'Noche de DJ', 'Guarda la fecha'])
})

test('the prompt asks for translated searchContent as plain strings', () => {
  assert.match(buildSystemPrompt({ category: 'Sale', languages: ['es'] }), /array of plain strings \(not objects\)/)
})

test('a tag equal to the category is removed from the base metadata', async () => {
  const gemini = fakeGemini({ ...RESPONSE, tags: ['Birthday', 'party', 'kids'], translations: {} })
  const result = await generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: CANDIDATES, category: 'birthday' })
  assert.deepEqual(result.tags, ['party', 'kids'])
})

test('generateAIMeta sends the preview, the numbered lines and the generation settings', async () => {
  const gemini = fakeGemini(RESPONSE)
  await generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: CANDIDATES, category: 'Birthday', languages: ['es', 'vi'] })

  const [request] = gemini.requests
  assert.deepEqual(request.parts[0], { inlineData: { mimeType: 'image/webp', data: PREVIEW.toString('base64') } })
  assert.equal(request.parts[1].text, buildUserText(CANDIDATES))
  assert.equal(request.systemInstruction, buildSystemPrompt({ category: 'Birthday', languages: ['es', 'vi'] }))
  assert.equal(request.maxOutputTokens, 3048)
  assert.equal(request.temperature, 0.2)
})

test('the output token budget grows with the languages up to the cap', async () => {
  const budgets = []
  const gemini = fakeGemini(request => { budgets.push(request.maxOutputTokens); return RESPONSE })
  await generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: [], category: 'A', languages: [] })
  await generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: [], category: 'A', languages: new Array(18).fill('es') })
  assert.deepEqual(budgets, [2048, 8192])
})

test('a poster without text never gets searchContent, even if the model invents some', async () => {
  const gemini = fakeGemini(RESPONSE)
  const result = await generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: [], category: 'Birthday' })
  assert.deepEqual(result.searchContent, [])
  assert.equal(result.diagnostics.invalidSearchContent, 3)
})

test('the AI casing is kept and the fallback only fixes lines whose words changed', async () => {
  const gemini = fakeGemini({
    ...RESPONSE,
    searchContent: [{ id: 1, display: 'Wishing you a great day' }, { id: 3, display: 'SAVE THE DATE' }],
  })
  const result = await generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: CANDIDATES, category: 'Birthday' })
  assert.deepEqual(result.searchContent, ['Happy Birthday', 'SAVE THE DATE'])
  assert.equal(result.diagnostics.displayFallbacks, 1)
})

test('generateAIMeta rejects an answer without a display name', async () => {
  const gemini = fakeGemini({ ...RESPONSE, displayName: '  ' })
  await assert.rejects(
    generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: CANDIDATES, category: 'Birthday' }),
    /no displayName/,
  )
})

test('tags and names are not re-cased', async () => {
  const gemini = fakeGemini({ ...RESPONSE, displayName: 'DJ iPhone Night', tags: ['dj', 'VIP', 'iPhone'] })
  const result = await generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: CANDIDATES, category: 'Party' })
  assert.equal(result.displayName, 'DJ iPhone Night')
  assert.deepEqual(result.tags, ['dj', 'VIP', 'iPhone'])
})

test('translateExistingMeta returns only the requested languages that were translated', async () => {
  const gemini = fakeGemini({
    es: { displayName: 'Hola', category: 'Saludo', tags: ['hola'], searchContent: [] },
    de: { displayName: '', category: '', tags: [], searchContent: [] },
    fr: { displayName: 'Salut', category: 'Salutation', tags: [], searchContent: [] },
  })
  const result = await translateExistingMeta({
    gemini,
    base: { displayName: 'Hello', category: 'Greeting', tags: ['hello'], searchContent: ['Say Hello'] },
    languages: ['es', 'de'],
  })
  assert.deepEqual(Object.keys(result), ['es'])
  assert.deepEqual(JSON.parse(gemini.requests[0].parts[0].text), {
    displayName: 'Hello',
    category: 'Greeting',
    tags: ['hello'],
    searchContent: ['Say Hello'],
  })
  assert.match(gemini.requests[0].systemInstruction, /"es":"Latin American Spanish"/)
})

test('translateExistingMeta accepts answers wrapped in a translations key and skips the call without languages', async () => {
  const gemini = fakeGemini({ translations: { es: { displayName: 'Hola', category: 'Saludo', tags: [], searchContent: [] } } })
  const base = { displayName: 'Hello', category: 'Greeting', tags: [], searchContent: [] }
  assert.deepEqual(Object.keys(await translateExistingMeta({ gemini, base, languages: ['es'] })), ['es'])
  assert.deepEqual(await translateExistingMeta({ gemini, base, languages: [] }), {})
  assert.equal(gemini.requests.length, 1)
})

test('the user text starts with the colours and orientation the code computed', () => {
  assert.equal(
    buildUserText(CANDIDATES, { colors: ['blue', 'white'], orientation: 'portrait' }).split('\n')[0],
    'Dominant colours: blue, white. Orientation: portrait.',
  )
  assert.equal(buildUserText([], { colors: ['red'] }), 'Dominant colours: red.\nNo text lines were found on the poster. Return an empty searchContent array.')
  assert.equal(buildUserText(CANDIDATES, { colors: [], orientation: '' }), buildUserText(CANDIDATES))
})

test('generateAIMeta passes the colours and orientation to the model', async () => {
  const gemini = fakeGemini(RESPONSE)
  await generateAIMeta({ gemini, previewBuffer: PREVIEW, candidates: CANDIDATES, category: 'Birthday', colors: ['gray'], orientation: 'square' })
  assert.match(gemini.requests[0].parts[1].text, /^Dominant colours: gray\. Orientation: square\.\n/)
})

test('the prompt asks for a distinguishing name and short phrases', () => {
  const prompt = buildSystemPrompt({ category: 'Clean', languages: [] })
  assert.match(prompt, /name one visible detail of THIS poster/)
  assert.match(prompt, /1-5 words\. Never a full sentence, a slogan or a single generic word/)
  assert.match(prompt, /Decide from what you see/)
})

test('requestRenames sends the taken names and the hints of each template, text only', async () => {
  const gemini = fakeGemini({ renames: [] })
  const target = {
    base: { displayName: 'Home Cleaning Promo', colors: ['green'], orientation: 'portrait', tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], searchContent: ['One', 'Two', 'Three', 'Four'] },
  }
  await requestRenames({
    gemini,
    plan: { categoryTitle: 'Clean', taken: ['Home Cleaning Promo', 'Window Flyer'] },
    batch: [target],
    languages: ['es', 'vi'],
  })

  const [request] = gemini.requests
  assert.equal(request.parts.length, 1)
  assert.equal(request.maxOutputTokens, 8192)
  assert.deepEqual(JSON.parse(request.parts[0].text), {
    category: 'Clean',
    takenNames: ['Home Cleaning Promo', 'Window Flyer'],
    rename: [{ id: 1, name: 'Home Cleaning Promo', colors: ['green'], orientation: 'portrait', tags: ['a', 'b', 'c', 'd', 'e', 'f'], searchContent: ['One', 'Two', 'Three'] }],
  })
  assert.equal(request.systemInstruction, buildRenameInstruction(['es', 'vi']))
})

test('the rename instruction asks for synonyms, unique names and plain string translations', () => {
  const text = buildRenameInstruction(['es', 'pt-BR'])
  assert.match(text, /synonym or a different way of saying the same thing/)
  assert.match(text, /differ from every name in takenNames/)
  assert.match(text, /"pt-BR":"Brazilian Portuguese"/)
  assert.match(text, /never objects/)
  assert.doesNotMatch(text, /\bnumber/i)
})
