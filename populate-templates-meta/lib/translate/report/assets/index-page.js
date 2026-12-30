const FILTERS = [
  ['all', 'Tất cả', () => true],
  ['errors', 'Bị chặn', item => item.errors],
  ['warnings', 'Cảnh báo', item => item.warnings],
  ['suspicious', 'AI nghi có lỗi', item => item.suspicious],
  ['fonts', 'Có đổi font', item => item.fontSame + item.fontPack + item.fontDefault],
  ['default', 'Dùng font mặc định', item => item.fontDefault],
  ['decor', 'Có chữ trang trí', item => item.decor],
  ['missing', 'Thiếu ngôn ngữ', item => item.done < item.total],
  ['sensitive', 'Chủ đề nhạy cảm', item => item.sensitive.length],
  ['edited', 'Đã sửa', item => item.edited],
]

const total = key => DATA.templates.reduce((sum, item) => sum + item[key], 0)
const grid = el('div', { class: 'grid' })
const search = el('input', { type: 'search', placeholder: 'Tìm category hoặc tên template', oninput: () => draw() })
const category = el('select', { onchange: () => draw() }, el('option', { value: '' }, 'Mọi category'),
  [...new Set(DATA.templates.map(item => item.category))].sort().map(name => el('option', { value: name }, name)))
let filter = 'all'

const filterButtons = FILTERS.map(([key, label, test]) => el('button', {
  onclick: () => { filter = key; draw() },
}, `${label} (${DATA.templates.filter(test).length})`))

const SHOWN = 3
const few = (list, count) => list.slice(0, count).join(', ') + (list.length > count ? ` +${list.length - count}` : '')

function blockedView(item) {
  return el('div', { class: 'blocked small' },
    item.blocked.slice(0, SHOWN).map(({ text, reason, languages }) => el('div', { title: languages.join(', ') },
      el('b', {}, reason), `: “${shorten(text)}” (${few(languages, 4)})`)),
    item.blocked.length > SHOWN && el('div', {}, `và ${item.blocked.length - SHOWN} chữ khác`))
}

function tile(item) {
  const start = filter === 'errors' ? `#${item.blocked[0].languages[0]}` : ''
  const fonts = item.fontSame + item.fontPack + item.fontDefault
  return el('a', { class: 'tile', href: `templates/${item.id}.html${start}` },
    item.image ? el('img', { src: item.image, alt: '', loading: 'lazy' }) : el('div', { class: 'no-image' }, 'Không có ảnh'),
    el('strong', {}, item.category),
    el('div', { class: 'muted small' }, item.zip),
    item.models.length > 0 && el('div', { class: 'muted small' }, `Dịch: ${item.models.map(({ model, languages }) => (item.models.length > 1 ? `${model} (${languages})` : model)).join(', ')}`),
    el('div', { class: 'badges' },
      badge(`${item.done}/${item.total} ngôn ngữ`, item.done < item.total ? 'warn' : 'ok'),
      item.errors > 0 && badge(`${item.errors} bị chặn`, 'error'),
      item.warnings > 0 && badge(`${item.warnings} cảnh báo`, 'warn'),
      item.suspicious > 0 && badge(`${item.suspicious} AI nghi lỗi`, 'warn'),
      fonts > 0 && badge(`${fonts} đổi font`),
      item.sensitive.length > 0 && badge(`Nhạy cảm: ${item.sensitive.join(', ')}`, 'warn'),
      item.decor > 0 && badge(`${item.decor} chữ trang trí`),
      item.edited > 0 && badge(`${item.edited} đã sửa`, 'ok')),
    item.blocked.length > 0 && blockedView(item))
}

function draw() {
  const test = FILTERS.find(([key]) => key === filter)[2]
  const query = search.value.trim().toLowerCase()
  const items = DATA.templates.filter(item => test(item) && (!category.value || item.category === category.value)
    && `${item.category} ${item.zip}`.toLowerCase().includes(query))
  FILTERS.forEach(([key], index) => filterButtons[index].classList.toggle('active', key === filter))
  grid.replaceChildren(...(items.length ? items.map(tile) : [el('p', { class: 'muted' }, 'Không có template nào khớp.')]))
}

const stat = (value, label, kind = '') => el('div', { class: `stat ${kind}` }, el('b', {}, value.toLocaleString('vi')), el('span', {}, label))
const cell = (value, kind) => el('td', { class: value && kind ? kind : value ? '' : 'zero' }, String(value))

document.body.append(
  el('header', {}, el('h1', {}, DATA.trial ? `Báo cáo bản thử "${DATA.trial}"` : 'Báo cáo bản dịch'), el('span', { class: 'muted' }, `Tạo lúc ${new Date(DATA.createdAt).toLocaleString('vi')}`), el('span', { class: 'grow' }), downloadButton),
  el('main', {},
    el('div', { class: 'stats' },
      stat(DATA.templates.length, 'template'), stat(total('layers'), 'chữ đã dịch'), stat(total('errors'), 'bị chặn', total('errors') ? 'error' : ''),
      stat(total('warnings'), 'cảnh báo'), stat(total('suspicious'), 'AI nghi có lỗi'), stat(total('fontSame') + total('fontPack') + total('fontDefault'), 'đổi font'),
      stat(total('edited'), 'người sửa')),
    el('details', {}, el('summary', {}, 'Số liệu theo từng ngôn ngữ'),
      el('div', { class: 'scroll' }, el('table', { class: 'numbers' },
        el('thead', {}, el('tr', {}, ['Ngôn ngữ', 'Template', 'Chữ', 'Bị chặn', 'Cảnh báo', 'AI nghi lỗi', 'Font cùng kiểu', 'Font phải tải thêm', 'Font mặc định'].map(text => el('th', {}, text)))),
        el('tbody', {}, DATA.languages.map(item => el('tr', {}, el('td', {}, `${item.name} (${item.code})`), cell(item.templates), cell(item.layers),
          cell(item.errors, 'error'), cell(item.warnings), cell(item.suspicious), cell(item.fontSame), cell(item.fontPack), cell(item.fontDefault, 'warn'))))))),
    el('div', { class: 'toolbar' }, filterButtons),
    el('div', { class: 'toolbar' }, search, category),
    grid))
draw()
