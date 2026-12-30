const number = (value, digits = 0) => (value === null || value === undefined ? 'chưa có' : value.toLocaleString('vi', { maximumFractionDigits: digits }))
const percent = value => (value === null ? 'chưa có' : `${number(value * 100, 1)}%`)
const VERDICT = { pass: ['Đạt', 'ok'], fail: ['Chưa đạt', 'error'], none: ['Chưa đủ dữ liệu', ''] }
const nameOf = code => DATA.languages.find(item => item.code === code)?.name ?? code

const withVerdict = ({ value, result }, note = '') => [percent(value), note && ` (${note})`, ' ', badge(...VERDICT[result])]
const sumRoles = (estimate, key) => (estimate.translate && estimate.review && estimate.translate[key] !== null && estimate.review[key] !== null
  ? estimate.translate[key] + estimate.review[key] : null)

const METRICS = [
  ['Model dịch', trial => trial.setup.model],
  ['Gửi kèm ảnh', trial => (trial.setup.image ? 'Có' : 'Không')],
  ['Chất lượng (phần chung của các bản thử)'],
  ['Template / chữ', trial => `${trial.quality.templates} / ${number(trial.quality.texts)}`],
  [`Chữ bị chặn (cần dưới ${percent(DATA.limits.blocked)})`, trial => withVerdict(trial.verdicts.blocked)],
  ['Chữ có cảnh báo', trial => percent(trial.quality.texts ? trial.quality.warnings / trial.quality.texts : null)],
  ['Chữ AI kiểm tra nghi lỗi', trial => `${number(trial.quality.doubted)}${trial.quality.unreviewed ? `, còn ${number(trial.quality.unreviewed)} chữ chưa kiểm tra` : ''}`],
  ['Người soát (chỉ tính ngôn ngữ đã đánh dấu soát xong)'],
  ['Chữ đã soát', trial => number(trial.quality.checked.texts)],
  ['Chữ người phải sửa', trial => `${number(trial.quality.checked.edited)} (${percent(trial.quality.checked.texts ? trial.quality.checked.edited / trial.quality.checked.texts : null)})`],
  [`Ngôn ngữ bị sửa nhiều nhất (cần dưới ${percent(DATA.limits.edited)})`, trial => withVerdict(trial.verdicts.edited, trial.verdicts.edited.language && nameOf(trial.verdicts.edited.language))],
  [`Lỗi AI kiểm tra bắt được (cần từ ${percent(DATA.limits.caught)})`, trial => withVerdict(trial.verdicts.caught, `${trial.quality.checked.caught}/${trial.quality.checked.judged}`)],
  ['Lỗi máy đã cảnh báo', trial => `${trial.quality.checked.caughtByRules}/${trial.quality.checked.judged}`],
  ['AI nghi lỗi và người có sửa', trial => `${trial.quality.checked.flaggedRight}/${trial.quality.checked.flagged}`],
  ['Đã dùng (mọi lần chạy của bản thử)'],
  ['Yêu cầu dịch / kiểm tra', trial => `${number(trial.usage.translate.requests)} / ${number(trial.usage.review.requests)}`],
  ['Chữ phải gửi lại', trial => number(trial.usage.resentTexts)],
  ['Token vào / ra', trial => `${number(trial.usage.translate.input + trial.usage.review.input)} / ${number(trial.usage.translate.output + trial.usage.review.output)}`],
  ['Thời gian chạy', trial => `${number(trial.usage.minutes, 1)} phút`],
  [`Ước tính cho ${number(DATA.population)} template`],
  ['Yêu cầu dịch / kiểm tra', trial => `${number(trial.estimate.translate?.requests)} / ${number(trial.estimate.review?.requests)}`],
  ['Tiền dịch', trial => (trial.estimate.translate?.cost == null ? 'chưa có' : `${number(trial.estimate.translate.cost)} USD`)],
  ['Tiền kiểm tra chéo', trial => (trial.estimate.review?.cost == null ? 'chưa có' : `${number(trial.estimate.review.cost)} USD`)],
  ['Tổng tiền', trial => { const cost = sumRoles(trial.estimate, 'cost'); return cost === null ? 'chưa có' : `${number(cost)} USD` }],
  [`Thời gian ít nhất, ${DATA.rpm} yêu cầu mỗi phút`, trial => (trial.estimate.translate ? `${number(Math.max(trial.estimate.translate.hours, trial.estimate.review?.hours ?? 0), 1)} giờ` : 'chưa có')],
]

const metrics = el('div', { class: 'scroll' }, el('table', { class: 'numbers compare' },
  el('thead', {}, el('tr', {}, el('th', {}, ''), DATA.trials.map(trial => el('th', {}, trial.name)))),
  el('tbody', {}, METRICS.map(([label, show]) => (show
    ? el('tr', {}, el('td', {}, label), DATA.trials.map(trial => el('td', {}, show(trial))))
    : el('tr', {}, el('th', { colSpan: DATA.trials.length + 1 }, label)))))))

const language = el('select', { onchange: () => draw(), 'aria-label': 'Ngôn ngữ' }, DATA.languages.map(item => el('option', { value: item.code }, `${item.name} (${item.code})`)))
if (DATA.languages.some(item => item.code === 'vi')) language.value = 'vi'
const onlyDifferent = el('input', { type: 'checkbox', checked: DATA.trials.length > 1, onchange: () => draw() })
const list = el('div', {})

function answerView(answer, trial, rtl) {
  return el('div', { class: 'cell' }, el('h3', {}, `${trial.name}: ${trial.setup.model}`),
    el('div', { class: 'draw', dir: rtl ? 'rtl' : 'ltr' }, answer.kept ? '(giữ nguyên, trang trí)' : answer.text || '(chưa có)'),
    answer.back && el('p', { class: 'note muted' }, `Dịch ngược: ${answer.back}`),
    answer.issues.map(text => el('p', { class: 'note' }, text)),
    answer.doubt && el('p', { class: 'note warn-text' }, `AI kiểm tra: ${answer.doubt}`),
    answer.edited !== null && el('p', { class: 'note' }, badge('Người sửa', 'ok'), ` ${answer.edited}`))
}

function draw() {
  const { code, rtl } = DATA.languages.find(item => item.code === language.value)
  const sections = DATA.templates.map(template => {
    const rows = (template.rows[code] ?? []).filter(row => !onlyDifferent.checked || new Set(row.answers.map(answer => answer.text)).size > 1)
    return rows.length > 0 && el('div', { class: 'split' },
      el('aside', {}, template.image ? el('img', { src: template.image, alt: 'Poster gốc' }) : el('div', { class: 'no-image' }, 'Không có ảnh'),
        el('strong', {}, template.category), el('div', { class: 'muted small' }, template.zip)),
      el('div', {}, rows.map(row => el('section', { class: 'row', style: { gridTemplateColumns: `repeat(${DATA.trials.length + 1}, minmax(0, 1fr))` } },
        el('div', { class: 'cell' }, el('h3', {}, 'Chữ gốc ', el('span', { class: 'muted' }, row.id)), el('div', { class: 'draw' }, row.source)),
        row.answers.map((answer, index) => answerView(answer, DATA.trials[index], rtl))))))
  }).filter(Boolean)
  list.replaceChildren(...(sections.length ? sections : [el('p', { class: 'muted' }, 'Không có chữ nào khớp ở ngôn ngữ này.')]))
}

document.body.append(
  el('header', {}, el('h1', {}, `So sánh bản thử: ${DATA.trials.map(trial => trial.name).join(', ')}`), el('span', { class: 'muted' }, `Tạo lúc ${new Date(DATA.createdAt).toLocaleString('vi')}`)),
  el('main', {}, metrics,
    el('p', { class: 'muted' }, 'Mẫu gồm các template khó nên ước tính thường cao hơn thực tế. Người soát có thể sửa vì sở thích, nên số "phải sửa" có thể cao hơn số lỗi thật.'),
    DATA.pairs > 0 ? [el('div', { class: 'toolbar' }, language, DATA.trials.length > 1 && el('label', {}, onlyDifferent, ' Chỉ hiện chữ dịch khác nhau')), list]
      : el('p', { class: 'warn-text' }, 'Các bản thử này không có template và ngôn ngữ nào chung.')))
if (DATA.pairs > 0) draw()
