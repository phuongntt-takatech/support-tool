const KEY = STORE + DATA.id
const FALLBACK = 'Roboto, "Noto Sans", system-ui, sans-serif'
const LEVELS = {
  same: ['Font cùng kiểu', ''],
  pack: ['Font phải tải thêm', 'warn'],
  default: ['Font mặc định của Android', 'error'],
}
const KEEP = {
  empty: 'rỗng', symbols: 'số hoặc ký hiệu', contact: 'web, email, số điện thoại', lorem: 'Lorem ipsum',
  'split-word': 'từ bị xé thành nhiều layer', 'single-letter': 'một chữ cái', ordinal: 'đuôi số thứ tự', decoration: 'trang trí',
}

const families = {}
document.head.append(el('style', {}, Object.entries(DATA.fonts).map(([name, file], index) => {
  families[name] = `report-font-${index}`
  return `@font-face { font-family: "${families[name]}"; src: url("../fonts/${file}"); }`
}).join('\n')))
const familyOf = name => (families[name] ? `"${families[name]}", ${FALLBACK}` : FALLBACK)

const saved = JSON.parse(storage.get(KEY) ?? 'null') ?? { categoryKey: DATA.categoryKey, zipKey: DATA.zipKey, edits: {} }
saved.checked ??= {}
saved.decor ??= {}
for (const [id, keep] of Object.entries(saved.decor)) if (DATA.decor.find(item => item.id === id)?.keep === keep) delete saved.decor[id]
for (const [code, done] of Object.entries(saved.checked)) if (Boolean(DATA.languages[code]?.checked) === done) delete saved.checked[code]
for (const [code, layers] of Object.entries(saved.edits)) {
  for (const [id, edit] of Object.entries(layers)) {
    const row = DATA.languages[code]?.rows.find(item => item.id === id)
    if (!row || row.text.trim() === edit.text.trim()) delete layers[id]
  }
}
persist()

function persist() {
  if (countEdits(saved)) storage.set(KEY, JSON.stringify(saved))
  else storage.remove(KEY)
  refreshDownload()
}

function setEdit(code, row, text) {
  const layers = saved.edits[code] ??= {}
  if (text === row.text) delete layers[row.id]
  else layers[row.id] = { base: layers[row.id]?.base ?? row.text, text }
  persist()
}

const codes = Object.keys(DATA.languages)
let language = codes.includes(location.hash.slice(1)) ? location.hash.slice(1) : codes.includes('vi') ? 'vi' : codes[0]
const problems = row => row.errors.length + row.warnings.length + (row.doubt ? 1 : 0)
const picker = el('select', { onchange: () => choose(picker.value) }, codes.map(code => {
  const item = DATA.languages[code]
  const count = item.rows.filter(problems).length + item.phrases.filter(phrase => phrase.doubt).length
  const stopped = item.rows.filter(row => row.errors.length).length
  return el('option', { value: code }, `${item.name} (${code})${stopped ? ` · ${stopped} BỊ CHẶN` : ''}${count ? ` · ${count} cần xem` : ''}`)
}))
const onlyProblems = el('input', { type: 'checkbox', onchange: () => draw() })
const checked = el('input', { type: 'checkbox', onchange: () => {
  if (checked.checked === DATA.languages[language].checked) delete saved.checked[language]
  else saved.checked[language] = checked.checked
  persist()
} })
const table = el('div', { class: 'rows' })
const phraseView = el('div', {})
const modelView = el('span', { class: 'muted small' })

function choose(code) {
  language = code
  history.replaceState(null, '', `#${code}`)
  draw()
}
const step = move => choose(codes[(codes.indexOf(language) + move + codes.length) % codes.length])

function fontCell(row) {
  if (!row.change) return el('div', { class: 'muted small' }, `Giữ font gốc: ${row.font || 'không ghi'}`)
  const [label, kind] = LEVELS[row.change.level]
  const reason = row.change.reason === 'unknown-font' ? 'Font lạ, không có trong bảng font'
    : row.change.missing.length ? `Font gốc không vẽ được: ${row.change.missing.join(' ')}` : 'Font gốc không hỗ trợ đủ ngôn ngữ này'
  const sample = (title, name) => el('div', { class: 'sample' }, el('span', { class: 'muted small' }, title),
    el('div', { class: 'draw', dir: 'auto', style: { fontFamily: familyOf(name) } }, row.shown))
  return el('div', {}, badge(label, kind),
    el('div', { class: 'samples' }, sample(`Trước: ${row.change.from}`, row.change.from), sample(`Sau: ${row.font === 'default' ? 'font mặc định (gần đúng)' : row.font}`, row.font)),
    el('div', { class: 'small' }, reason, row.change.pack && row.change.pack !== 'common' ? ` · gói ${row.change.pack}` : ''))
}

function rowView(row) {
  const item = DATA.languages[language]
  const source = DATA.source[row.id]
  const edit = saved.edits[language]?.[row.id]
  const undo = el('button', { class: 'small', onclick: () => { setEdit(language, row, row.text); draw() } }, 'Hoàn tác')
  const lineNote = el('span', { class: 'small error-text' })
  const input = el('textarea', {
    value: edit?.text ?? row.text, dir: item.rtl ? 'rtl' : 'ltr', spellcheck: false, rows: Math.max(source.stacked ? 1 : source.lines ?? 1, 1),
    style: { fontFamily: familyOf(row.font) }, 'aria-label': `Bản dịch ${row.id}`,
    oninput: () => { setEdit(language, row, input.value); mark(); drawPhrases() },
  })
  const view = el('section', { class: 'row', id: `row-${row.id}` },
    el('div', { class: 'cell' }, el('h3', {}, 'Chữ gốc ', el('span', { class: 'muted' }, row.id)),
      el('div', { class: 'draw', style: { fontFamily: familyOf(source.fontName) } }, source.text), source.stacked && badge('Xếp dọc, sửa như từ bình thường'), DATA.shadowed.includes(row.id) && badge('Có bóng, tool tự chép sang')),
    el('div', { class: 'cell' }, el('h3', {}, 'Bản dịch ', row.state === 'edited' && badge('Người sửa', 'ok')), input, el('div', { class: 'line' }, undo, lineNote)),
    el('div', { class: 'cell' }, el('h3', {}, 'Dịch ngược'),
      row.back ? el('div', { class: 'back' }, row.back) : el('div', { class: 'muted' }, row.state === 'edited' ? 'Không có, vì người đã sửa' : 'Chưa kiểm tra chéo')),
    el('div', { class: 'cell' }, el('h3', {}, 'Lỗi và cảnh báo'),
      row.errors.map(text => el('p', { class: 'note error-text' }, `Chặn: ${text}`)),
      row.warnings.map(text => el('p', { class: 'note' }, text)),
      row.reused && el('p', { class: 'note muted' }, `Dùng lại từ ${row.reused}`),
      row.doubt && el('p', { class: 'note warn-text' }, `AI kiểm tra: ${row.doubt}`),
      !problems(row) && el('div', { class: 'muted' }, 'Không có')),
    el('div', { class: 'cell' }, el('h3', {}, 'Font'), fontCell(row)))

  function mark() {
    const changed = Boolean(saved.edits[language]?.[row.id])
    view.classList.toggle('changed', changed)
    undo.hidden = !changed
    const lines = input.value.trim().split('\n').length
    const short = lines < source.lines && lines === input.value.trim().split(/\s+/).length
    lineNote.textContent = changed && !source.stacked && source.lines && lines !== source.lines && !short ? `Cần ${source.lines} dòng, đang có ${lines}` : ''
  }
  mark()
  return view
}

const flat = text => text.replace(/\s+/g, ' ').trim()
function drawPhrases() {
  const item = DATA.languages[language]
  const textOf = id => saved.edits[language]?.[id]?.text ?? item.rows.find(row => row.id === id)?.text ?? ''
  const changed = phrase => phrase.layers.some(id => saved.edits[language]?.[id])
  phraseView.replaceChildren(...item.phrases.filter(phrase => !onlyProblems.checked || phrase.doubt).map(phrase => el('div', { class: `phrase${phrase.doubt && !changed(phrase) ? ' doubt' : ''}` },
    el('div', { class: 'muted small' }, `Đọc liền: ${phrase.layers.map(id => flat(DATA.source[id].text)).join(' ')}`),
    el('div', { class: 'draw', dir: item.rtl ? 'rtl' : 'ltr' }, phrase.layers.map(id => flat(textOf(id))).join(item.joint)),
    changed(phrase) ? el('div', { class: 'small muted' }, 'Bạn đang sửa, AI chưa kiểm tra câu này') : [
      phrase.back && el('div', { class: 'small muted' }, `Dịch ngược: ${phrase.back}`),
      phrase.doubt && el('div', { class: 'small warn-text' }, `AI kiểm tra: ${phrase.doubt}`)])))
}

function draw() {
  drawPhrases()
  const item = DATA.languages[language]
  picker.value = language
  modelView.textContent = item.models.length ? `Dịch bằng ${item.models.join(', ')}` : ''
  checked.checked = saved.checked[language] ?? item.checked
  const rows = item.rows.filter(row => !onlyProblems.checked || problems(row))
  table.replaceChildren(...(rows.length ? rows.map(rowView) : [el('p', { class: 'muted' }, 'Không có dòng nào cần xem ở ngôn ngữ này.')]))
}

const BY = { ai: 'AI', code: 'Tool', person: 'Người soát' }
const keptNow = item => saved.decor[item.id] ?? item.keep
const decorTitle = el('summary', {})
function countDecor() {
  decorTitle.textContent = `Chữ trang trí, giữ nguyên ở mọi ngôn ngữ (${DATA.decor.filter(keptNow).length}/${DATA.decor.length})`
}
const decorView = el('details', { class: 'decor', open: DATA.decor.some(keptNow) }, decorTitle,
  el('p', { class: 'muted small' }, 'Đánh dấu chữ chỉ để trang trí. Bỏ dấu nếu chữ đó cần dịch.'),
  DATA.decor.map(item => {
    const box = el('input', { type: 'checkbox', checked: keptNow(item), onchange: () => {
      if (box.checked === item.keep) delete saved.decor[item.id]
      else saved.decor[item.id] = box.checked
      persist()
      countDecor()
    } })
    return el('label', { class: 'choice' }, box, el('span', {}, el('b', {}, item.text.replace(/\s*\n\s*/g, ' / ')), ' ',
      el('span', { class: 'muted small' }, `${item.id}. ${item.by ? `${BY[item.by]}: ${item.reason || (item.by === 'code' ? 'luôn là nội dung' : 'không ghi lý do')}` : 'Chưa xét'}`)))
  }))
countDecor()

const blockedBox = DATA.blocked.length > 0 && el('section', { class: 'blocked box' },
  el('b', {}, `Bị chặn ${DATA.blocked.reduce((sum, item) => sum + item.languages.length, 0)} chữ`),
  el('div', { class: 'small' }, 'Ngôn ngữ có chữ bị chặn sẽ không được đẩy lên, các ngôn ngữ khác vẫn đẩy bình thường. Bấm vào ngôn ngữ để tới chỗ cần sửa.'),
  DATA.blocked.map(item => el('div', { class: 'reason' },
    el('div', {}, el('b', {}, item.reason), `: “${shorten(item.text)}” `, el('span', { class: 'muted small' }, item.layer)),
    item.fix && el('div', { class: 'small' }, `Cách sửa: ${item.fix}`),
    el('div', { class: 'line' }, item.languages.map(({ code, detail }) => el('button', { class: 'small', title: detail, onclick: () => { choose(code); document.getElementById(`row-${item.layer}`)?.scrollIntoView({ block: 'center' }) } }, `${DATA.languages[code].name}${detail ? `: ${detail}` : ''}`))))))

const kept = Object.entries(DATA.source).filter(([, source]) => source.action === 'keep' && source.reason !== 'decoration')
document.body.append(
  el('header', {}, el('a', { href: '../index.html' }, '← Danh sách'), el('h1', {}, DATA.category), el('span', { class: 'muted small' }, DATA.zip), el('span', { class: 'grow' }), downloadButton),
  el('main', { class: 'split' },
    el('aside', {},
      DATA.image ? el('img', { src: `../${DATA.image}`, alt: 'Poster gốc' }) : el('div', { class: 'no-image' }, 'Không có ảnh'),
      DATA.summary && el('p', { class: 'note' }, el('b', {}, 'AI hiểu poster: '), DATA.summary),
      DATA.models.length > 0 && el('p', { class: 'note muted' }, `Model dịch: ${DATA.models.map(({ model, languages }) => `${model} (${languages} ngôn ngữ)`).join(', ')}`),
      DATA.sensitive.length > 0 && el('p', { class: 'note warn-text' }, `Chủ đề nhạy cảm (${DATA.sensitive.join(', ')}), hãy đọc hết các ngôn ngữ.`),
      DATA.notTranslated.length > 0 && el('p', { class: 'note warn-text' }, `Chưa dịch đủ: ${DATA.notTranslated.join(', ')}`),
      Object.entries(DATA.failures).map(([code, text]) => el('p', { class: 'note error-text' }, `${code}: ${text}`)),
      DATA.fontsMissing.length > 0 && el('p', { class: 'note muted' }, `Không tìm thấy file font để vẽ thử: ${DATA.fontsMissing.join(', ')}`),
      kept.length > 0 && el('details', {}, el('summary', {}, `Chữ giữ nguyên (${kept.length})`),
        kept.map(([id, source]) => el('p', { class: 'small' }, `${id}: ${source.text || '(trống)'} `, el('span', { class: 'muted' }, KEEP[source.reason] ?? ''))))),
    el('div', {}, blockedBox, decorView,
      el('div', { class: 'toolbar' }, el('button', { onclick: () => step(-1), 'aria-label': 'Ngôn ngữ trước' }, '‹'), picker, el('button', { onclick: () => step(1), 'aria-label': 'Ngôn ngữ sau' }, '›'),
        el('label', {}, onlyProblems, ' Chỉ hiện dòng cần xem'), el('label', {}, checked, ' Đã soát xong ngôn ngữ này'), modelView),
      phraseView,
      table)))
if (language) draw()
