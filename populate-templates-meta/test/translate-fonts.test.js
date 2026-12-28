import test from 'node:test'
import assert from 'node:assert/strict'
import { assignFonts, DEFAULT_FONT, findCandidates, loadFontSupport, missingChars, parseFontSupport } from '../lib/translate/fonts.js'

const fonts = await loadFontSupport()
const layer = (id, fontName, text, source = 'TEXT') => ({ id, fontName, text, source })
const assign = (language, ...layers) => assignFonts({ fonts, language, layers })

test('font-support.json holds every scanned font with a known style and pack', () => {
  assert.equal(fonts.size, 212)
  const styles = new Set(['bold-condensed', 'bold-sans', 'light-sans', 'script', 'handwriting', 'serif', 'bold-serif', 'decorative'])
  for (const font of fonts.values()) {
    assert.ok(styles.has(font.style), font.name)
    assert.ok(['common', 'vi', 'ko', 'ja'].includes(font.pack), font.name)
    assert.ok(font.ranges.length, font.name)
  }
})

test('parseFontSupport rejects another format', () => {
  assert.throws(() => parseFontSupport({ version: 2, fonts: {} }), /Unsupported/)
  assert.throws(() => parseFontSupport(null), /Unsupported/)
})

test('the original font is kept, and not written, when it draws the translation', () => {
  assert.deepEqual(assign('id', layer('Text_1', 'BEBAS.ttf', 'DISKON 50%')), { fonts: {}, changes: [] })
  assert.deepEqual(assign('es', layer('Text_1', 'Bebas Neue.otf', 'FELIZ CUMPLEAÑOS')).fonts, {})
})

test('a font of the same style replaces one that lacks a letter', () => {
  assert.deepEqual(assign('vi', layer('Text_1', 'Bebas Neue.otf', 'TIỆC SINH NHẬT')).fonts, { Text_1: 'Oswald-Bold.ttf' })
  assert.deepEqual(assign('ar', layer('Text_1', 'ProximaNova-Semibold.otf', 'عيد ميلاد سعيد')).fonts, { Text_1: 'Cairo-Bold.ttf' })
  assert.deepEqual(assign('th', layer('Text_1', 'BEBAS.ttf', 'สุขสันต์วันเกิด')).fonts, { Text_1: 'NotoSansThai_ExtraCondensed-Bold.ttf' })
})

test('default is written when no font of the style supports the language', () => {
  assert.deepEqual(assign('am', layer('Text_1', 'BEBAS.ttf', 'መልካም ልደት')).fonts, { Text_1: DEFAULT_FONT })
  assert.deepEqual(assign('ar', layer('Text_1', 'GreatVibes-Regular.otf', 'عيد ميلاد سعيد')).fonts, { Text_1: DEFAULT_FONT })
  assert.deepEqual(assign('he', layer('Text_1', 'ProximaNova-Semibold.otf', 'יום הולדת שמח')).fonts, { Text_1: DEFAULT_FONT })
})

test('layers sharing an original font share the replacement', () => {
  const result = assign('vi',
    layer('Text_1', 'Bebas Neue.otf', 'TIỆC SINH NHẬT'),
    layer('Text_2', 'Bebas Neue.otf', 'LAN'),
    layer('Text_3', 'Roboto-Light.ttf', 'Mời bạn'))
  assert.equal(result.fonts.Text_2, result.fonts.Text_1)
  assert.equal(result.fonts.Text_3, undefined)
})

test('every font change is reported once per original font, with the letters that caused it', () => {
  const { changes } = assign('vi',
    layer('Text_1', 'Bebas Neue.otf', 'TIỆC'),
    layer('Text_2', 'Bebas Neue.otf', 'LAN'))
  assert.deepEqual(changes, [
    { from: 'Bebas Neue.otf', to: 'Oswald-Bold.ttf', reason: 'missing-chars', missing: ['Ệ'], pack: 'common', layers: ['Text_1', 'Text_2'] },
  ])
  assert.equal(assign('am', layer('Text_1', 'BEBAS.ttf', 'ልደት')).changes[0].to, DEFAULT_FONT)
})

test('a layer without a font name is left alone', () => {
  assert.deepEqual(assign('vi', layer('Text_1', undefined, 'Tiệc')), { fonts: {}, changes: [] })
})

test('an unknown font falls back to default and is reported', () => {
  assert.deepEqual(assign('es', layer('Text_1', 'New.ttf', 'Hola')), {
    fonts: { Text_1: DEFAULT_FONT },
    changes: [{ from: 'New.ttf', to: DEFAULT_FONT, reason: 'unknown-font', missing: [], pack: null, layers: ['Text_1'] }],
  })
})

test('missingChars ignores spaces, emoji and symbols the source already had', () => {
  const bebas = fonts.get('BEBAS.ttf')
  assert.deepEqual(missingChars(bebas, 'A B\n🎉'), [])
  assert.deepEqual(missingChars(bebas, '★ SALE', '★ SALE'), [])
  assert.deepEqual(missingChars(bebas, 'É ★', 'É'), ['É', '★'])
})

test('decomposed text is compared in its composed form', () => {
  assert.deepEqual(missingChars(fonts.get('Oswald-Bold.ttf'), 'Tiệc'.normalize('NFD')), [])
})

test('letters a font declares but does not draw count as missing', () => {
  assert.ok(missingChars(fonts.get('American Captain.otf'), 'é').length)
})

test('candidates are ordered by pack, then by how often templates use them', () => {
  const font = (pack, layers, languages = ['vi']) => ({ style: 'script', pack, layers, languages, chars: '41-5a' })
  const table = parseFontSupport({
    version: 1,
    fonts: {
      ja: font('ja', 90), vi: font('vi', 80), rare: font('common', 1), popular: font('common', 5),
      other: font('common', 99, ['es']), serif: { ...font('common', 99), style: 'serif' },
    },
  })
  assert.deepEqual(findCandidates(table, 'script', 'vi').map(item => item.name), ['popular', 'rare', 'vi', 'ja'])
})
