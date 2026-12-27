'use strict'

/**
 * time.skill.cjs — local time, date and weekday, always in Asia/Shanghai.
 * `ctx.now` may be a function returning a Date, a Date, or a timestamp.
 */

const { commandCandidates, resolveNow } = require('./lib/text.cjs')

const TIMEZONE = 'Asia/Shanghai'
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

const CLOCK_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

const TIME_RE = /^(?:你?(?:知道|猜猜|看|看一下|看下|看看|报|报一下|报下|查|查一下|查下|告诉我|说一下|说说)?)?(?:现在|当前|这会儿)?(?:是)?(?:几点|几点钟|什么时间|啥时间|什么时刻|几时)(?:了|啦|呀|啊|吗)?$/u
const CLOCK_RE = /^(?:报时|(?:现在|当前)?(?:的)?(?:时间|时刻)|(?:你)?(?:看一下|看下|看看|报一下|报下|查一下|告诉我)(?:现在|当前)?(?:的)?(?:时间|时刻))$/u
const DATE_RE = /^(?:今天|今日|现在)?(?:是)?(?:几月几号|几月几日|几号|多少号|什么日期|什么日子|日期)(?:了|啦|呀|啊)?(?:[，,\s]*(?:是)?(?:星期几|周几|礼拜几))?$/u
const WEEKDAY_RE = /^(?:今天|今日|现在)?(?:是)?(?:星期几|周几|礼拜几)(?:了|啦|呀|啊)?$/u

function shanghaiParts(date) {
  const parts = CLOCK_FORMAT.formatToParts(date)
  const get = (type) => {
    const found = parts.find(part => part.type === type)
    return found ? found.value : ''
  }
  const hour = Number(get('hour')) % 24
  const minute = Number(get('minute'))
  const month = Number(get('month'))
  const day = Number(get('day'))
  const year = Number(get('year'))
  // Asia/Shanghai is fixed UTC+8 (no DST), so the weekday is unambiguous.
  const weekdayIndex = new Date(date.getTime() + 8 * 3600 * 1000).getUTCDay()
  return { year, month, day, hour, minute, weekday: WEEKDAYS[weekdayIndex] }
}

function periodFor(hour) {
  if (hour < 5) return '夜深了'
  if (hour < 11) return '早上好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

function match(rawText) {
  for (const text of commandCandidates(rawText)) {
    if (!text) continue
    if (TIME_RE.test(text) || CLOCK_RE.test(text)) return { kind: 'time' }
    if (DATE_RE.test(text)) return { kind: 'date', withWeekday: /星期几|周几|礼拜几/u.test(text) }
    if (WEEKDAY_RE.test(text)) return { kind: 'weekday' }
  }
  return null
}

function execute(ctx) {
  const kind = ctx.match && ctx.match.kind
  const parts = shanghaiParts(resolveNow(ctx.now))
  const data = {
    kind,
    timezone: TIMEZONE,
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    weekday: parts.weekday,
  }
  if (kind === 'time') {
    const period = periodFor(parts.hour)
    const answer = parts.minute === 0
      ? `${period}，现在是 ${parts.hour} 点整。`
      : `${period}，现在是 ${parts.hour} 点 ${parts.minute} 分。`
    return { answer, data }
  }
  if (kind === 'date') {
    return { answer: `今天是 ${parts.month} 月 ${parts.day} 日，${parts.weekday}。`, data }
  }
  if (kind === 'weekday') {
    return { answer: `今天是${parts.weekday}。`, data }
  }
  return { handled: false }
}

module.exports = {
  id: 'time',
  name: '时间与日期',
  priority: 85,
  description: '现在几点、今天几号、星期几，固定 Asia/Shanghai 时区。',
  match,
  execute,
}
