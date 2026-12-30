const UNIT = String.raw`(?<![\p{L}\d:.,])(\d{1,2})`
const MINUTES = String.raw`(?:\s?:\s?(\d{2})|\.(\d{2}))?`
const MERIDIEM = String.raw`([ap])\.?\s?m\b\.?`

const PATTERNS = [
  {
    regex: new RegExp(`${UNIT}${MINUTES}\\s*(?:-|–|~|to|until)\\s*(\\d{1,2})${MINUTES}\\s*:?\\s*${MERIDIEM}`, 'giu'),
    read([, h1, m1a, m1b, h2, m2a, m2b, half]) {
      const end = clock(h2, m2a ?? m2b, half)
      let start = clock(h1, m1a ?? m1b, half)
      if (start && end && start.hour > end.hour) start = clock(h1, m1a ?? m1b, half.toLowerCase() === 'p' ? 'a' : 'p')
      return start && end ? [start, end] : null
    },
  },
  {
    regex: new RegExp(`${UNIT}${MINUTES}\\s*:?\\s*${MERIDIEM}`, 'giu'),
    read: ([, hour, a, b, half]) => one(clock(hour, a ?? b, half)),
  },
  {
    regex: /(?<![\p{L}\d:.,])(\d{1,2})\s?['’`]?\s?o?['’`]\s?clock(?:\s+in\s+the)?\s+(morning|afternoon|evening|night)/giu,
    read: ([, hour, part]) => one(clock(hour, undefined, /morning/i.test(part) ? 'a' : 'p')),
  },
  {
    regex: /(오전|새벽|아침|오후|저녁|밤)\s*(\d{1,2})\s*(?:시(?:\s*(\d{1,2})\s*분)?|:(\d{2}))/gu,
    read: ([, part, hour, a, b]) => one(clock(hour, a ?? b, /오전|새벽|아침/.test(part) ? 'a' : 'p')),
  },
  {
    regex: /(凌晨|早上|上午|中午|下午|晚上)\s*(\d{1,2})(?:\s*点(?:\s*(\d{1,2})\s*分)?|\s?[:：]\s?(\d{2}))/gu,
    read: ([, part, hour, a, b]) => one(clock(hour, a ?? b, /凌晨|早上|上午/.test(part) ? 'a' : 'p')),
  },
  {
    regex: /(?<!\d)(\d{1,2})\s*giờ(?:\s*(\d{1,2}))?\s*(sáng|trưa|chiều|tối|đêm)/giu,
    read: ([, hour, minute, part]) => one(clock(hour, minute, /sáng/i.test(part) ? 'a' : 'p')),
  },
  {
    regex: /(?<![\p{L}\d:.,])([01]?\d|2[0-3])\s?(?::\s?([0-5]\d)\s?h?|h([0-5]\d)?)(?![\p{L}\d])/giu,
    read: ([, hour, a, b]) => [{ hour: Number(hour), minute: a ?? b ?? '00', exact: true }],
  },
]

const one = time => time && [time]

function clock(rawHour, minute = '00', half) {
  const hour = Number(rawHour)
  if (hour > 23 || Number(minute) > 59) return null
  if (hour > 12) return { hour, minute: minute.padStart(2, '0'), exact: true }
  return { hour: (hour % 12) + (half.toLowerCase() === 'p' ? 12 : 0), minute: minute.padStart(2, '0'), exact: false }
}

/** Finds clock times. exact: written as 24-hour time, or without saying morning or evening. */
export function findTimes(text) {
  const found = []
  let rest = text
  for (const { regex, read } of PATTERNS) {
    rest = rest.replace(regex, (...args) => {
      const match = args.slice(0, args.findIndex(value => typeof value === 'number'))
      const times = read(match)
      if (!times) return match[0]
      const index = args.find(value => typeof value === 'number')
      times.forEach((time, order) => found.push({ ...time, index, order, source: match[0].trim() }))
      return ' '.repeat(match[0].length)
    })
  }
  found.sort((a, b) => a.index - b.index || a.order - b.order)
  return { times: found, rest }
}

export function partOfDay(hour) {
  if (hour < 5) return 'midnight'
  if (hour < 12) return 'morning'
  if (hour === 12) return 'noon'
  if (hour < 16) return 'afternoon'
  if (hour < 18) return 'lateAfternoon'
  if (hour < 20) return 'earlyEvening'
  return hour < 22 ? 'evening' : 'night'
}

export function formatTime({ hour, minute, exact }, rules) {
  const hasMinutes = minute !== '00'
  if (rules.clock === 'h24') {
    const template = hasMinutes ? rules.time24.minute : rules.time24.hour
    const pad = rules.time24.padHour || (hour === 0 && /00|\{m\}/.test(template))
    return { hour, minute, text: template.replace('{h}', pad ? String(hour).padStart(2, '0') : hour).replace('{m}', minute) }
  }
  if (exact) return { hour, minute, text: `${hour}:${minute}` }
  const twelve = hour % 12 || 12
  const shown = rules.clock === 'offset6' ? (twelve > 6 ? twelve - 6 : twelve + 6) : twelve
  const value = hasMinutes ? `${shown}:${minute}` : `${shown}${rules.hourSuffix}`
  return { hour: shown, minute, text: rules.time[partOfDay(hour)].replace('{t}', value) }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const MONTH_WORD = /(?<!\p{L})(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|orber|ember)?(?!\p{L})/giu
const DAY_WORD = /(?<!\p{L})(mon|tue|wed|thu|fri|sat|sun)(?:day|s|sday|nesday|r|rs|rsday|urday)?(?!\p{L})/giu
const MONTH_NUMBER = /(?<!\d)(1[0-2]|0?[1-9])\s*[월月]|tháng\s*(1[0-2]|0?[1-9])(?!\d)/giu

const unique = values => [...new Set(values)]

export function findMonths(text) {
  return unique([
    ...[...text.matchAll(MONTH_WORD)].map(match => MONTHS.indexOf(match[1].toLowerCase()) + 1),
    ...[...text.matchAll(MONTH_NUMBER)].map(match => Number(match[1] ?? match[2])),
  ])
}

export function findWeekdays(text) {
  const asian = [...text.matchAll(/([월화수목금토일])요일|\(([월화수목금토일])\)|(?:星期|周)([一二三四五六日天])/gu)]
    .map(match => Math.min(6, '월화수목금토일'.includes(match[1] ?? match[2] ?? '-')
      ? '월화수목금토일'.indexOf(match[1] ?? match[2])
      : '一二三四五六日天'.indexOf(match[3])))
  return unique([...[...text.matchAll(DAY_WORD)].map(match => DAYS.indexOf(match[1].toLowerCase())), ...asian])
}

/** The part of the approved date table a request needs. */
export function dateRules(rules, { months, weekdays }) {
  return {
    ...(months.length ? {
      months: Object.fromEntries(months.map(month => [month, {
        alone: rules.standalone[month - 1], inDate: rules.inDate[month - 1], short: rules.short[month - 1],
      }])),
    } : {}),
    ...(weekdays.length ? {
      weekdays: Object.fromEntries(weekdays.map(day => [DAYS[day], { full: rules.weekday[day], short: rules.weekdayShort[day] }])),
    } : {}),
    patterns: { full: rules.full, dayMonth: rules.dayMonth, weekdayDate: rules.weekdayDate, monthYear: rules.monthYear },
    labels: rules.labels,
  }
}
