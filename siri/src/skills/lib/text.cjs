'use strict'

/**
 * Shared Chinese command preprocessing for built-in skills. Plain CommonJS so
 * both the skills and tests can require it directly. Not a skill itself (the
 * registry only loads `*.skill.cjs`).
 */

const TRAILING_PUNCT = /[\s。．.!！?？~～,，、;；:：…"”’」』】]+$/u
const LEADING_NOISE = /^(?:嗯|呃|额|那个|这个嘛|喂)[，,、\s]+/u
// "Siri…" / "Hey Siri, …" at the start, but never the bare wake word alone.
const WAKE_WORD = /^(?:(?:hey|hi|hello|ok|okay)\s+)?siri(?:呀|啊)?(?:[\s,，:：!！、-]+|(?=[\u4e00-\u9fff]))/iu
const POLITE_PREFIX = /^(?:请问|请|麻烦帮我|麻烦你|麻烦|拜托你|拜托|帮我|帮忙|给我|能不能帮我|能不能|能帮我|可以帮我|可不可以帮我|可不可以|可以|能否)[，,\s]*/u
const THANKS_SUFFIX = /^(.*?)(?:[，,\s]*(?:好吗|可以吗|行吗|好不好|行不行|谢谢|谢谢你|谢啦|多谢))+$/u
const PARTICLE_SUFFIX = /[吧呗呀啊哦嘛啦了哇]+$/u
const APP_SUFFIX_RE = /(?:应用程序|应用软件|客户端|应用|软件|程序|app)$/iu

function normalizeKey(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/gu, '')
    .replace(/[“”"'‘’「」『』《》]/gu, '')
}

/** Trim + normalise text without changing what the user asked. */
function cleanText(input) {
  let text = String(input ?? '').normalize('NFKC').replace(/[\u3000\u00a0]/gu, ' ').replace(/\s+/gu, ' ').trim()
  text = text.replace(TRAILING_PUNCT, '').trim()
  return text
}

/**
 * Strip wake word, filler, polite prefixes and trailing "好吗/谢谢" tails.
 * Examples: "Siri，帮我打开一下微信吧" -> "帮我打开一下微信吧" -> "打开一下微信吧".
 */
function prepareText(input) {
  let text = cleanText(input)
  for (let i = 0; i < 4; i += 1) {
    const before = text
    text = text.replace(LEADING_NOISE, '').trim()
    const thanks = text.match(THANKS_SUFFIX)
    if (thanks && thanks[1] && thanks[1].trim()) text = thanks[1].trim()
    const wake = text.match(WAKE_WORD)
    if (wake && text.length > wake[0].length) text = text.slice(wake[0].length).trim()
    text = text.replace(POLITE_PREFIX, '').trim()
    text = text.replace(TRAILING_PUNCT, '').trim()
    if (text === before) break
  }
  return text.replace(/\s+/gu, ' ').trim()
}

/** "微信吧" -> "微信"; never returns an empty string. */
function stripTrailingParticles(value) {
  let text = String(value ?? '').trim()
  for (let i = 0; i < 3; i += 1) {
    const next = text.replace(PARTICLE_SUFFIX, '').trim()
    if (!next || next === text) break
    text = next
  }
  return text
}

/** Remove a trailing app-word ("应用/软件/客户端/app") if something remains. */
function stripAppSuffix(value) {
  const text = String(value ?? '').trim()
  const next = text.replace(APP_SUFFIX_RE, '').trim()
  return next || text
}

/** Resolve ctx.now (function, Date, timestamp or string) into a valid Date. */
function resolveNow(now) {
  let value
  try { value = typeof now === 'function' ? now() : now } catch { value = undefined }
  if (value === undefined || value === null) value = Date.now()
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? new Date() : date
}

module.exports = { normalizeKey, cleanText, prepareText, stripTrailingParticles, stripAppSuffix, resolveNow }
