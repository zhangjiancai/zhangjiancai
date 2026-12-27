'use strict'

/**
 * Shared Chinese command preprocessing for built-in skills. Plain CommonJS so
 * both the skills and tests can require it directly. Not a skill itself (the
 * registry only loads `*.skill.cjs`).
 *
 * ASR transcripts are noisy: SenseVoice may prepend a spurious sentence
 * ("日本。打开记事本。"), insert fillers ("嗯，那个，…"), or repeat the wake word.
 * `commandCandidates()` turns one transcript into ordered, still-anchored
 * candidate clauses. Skills match each candidate with their normal anchored
 * patterns, so commands can appear after a noisy prefix without scanning
 * arbitrary substrings of statements or questions.
 */

const TRAILING_PUNCT = /[\s。．.!！?？~～,，、;；:：…"”’」』】]+$/u
const LEADING_NOISE = /^(?:嗯|呃|额|那个|这个嘛|喂|哎|诶|唉)[，,、\s]+/u
// "你好，现在几点" / "嗨，Siri，打开微信": a greeting prefix followed by a
// separator. Only stripped when something follows, so the bare greeting "你好"
// keeps its identity.skill meaning.
const GREETING_PREFIX = /^(?:你好|您好|嗨|哈喽|哈啰|早上好|早安|上午好|中午好|下午好|晚上好|hello|hi|hey)[，,、\s]+/iu
// Only removes "那就/然后/好了…" when an explicit command phrase follows.
const DISCOURSE_PREFIX = /^(?:那就|那么|那|然后|好了|好啦|行吧|对了)\s*(?=(?:你)?(?:请|麻烦|拜托|帮我|帮忙|给我|能不能|可不可以|可以|能否)?(?:打开|开一下|启动|运行|开启|关闭|关掉|关一下|关了|退出|结束|把))/u
// "Siri…" / "Hey Siri, …" / "嘿 Siri，…" at the start, never the bare wake word alone.
const WAKE_WORD = /^(?:(?:hey|hi|hello|ok|okay|嘿|嗨|喂)\s*)?siri(?:呀|啊)?(?:[\s,，:：!！、-]+|(?=[\u4e00-\u9fff]))/iu
const POLITE_PREFIX = /^(?:请问|请|麻烦帮我|麻烦你|麻烦|拜托你|拜托|帮我|帮忙|给我|能不能帮我|能不能|能帮我|可以帮我|可不可以帮我|可不可以|可以|能否)[，,\s]*/u
// "你帮我打开…" / "你打开…" (only directly followed by a polite+command phrase).
const YOU_COMMAND_PREFIX = /^你(?=(?:请|麻烦)?(?:帮我|帮忙|给我|能不能帮我|能不能|能帮我|可以帮我|可不可以帮我|可不可以|可以|能否)?(?:打开|开一下|启动|运行|开启|关闭|关掉|关一下|关了|退出|结束|把))/u
// Courtesy tails we may drop. "可以吗/行吗" are intentionally NOT here: those
// remain questions ("把记事本关掉可以吗" -> DSH), only 好吗/好不好 are treated
// as polite request tags, as specified for voice commands.
const THANKS_SUFFIX = /^(.*?)(?:[，,\s]*(?:好吗|好不好|谢谢|谢谢你|谢啦|谢了|多谢|thank you|thanks|thx))+$/iu
const PARTICLE_SUFFIX = /[吧呗呀啊哦嘛啦了哇]+$/u
const APP_SUFFIX_RE = /(?:应用程序|应用软件|客户端|应用|软件|程序|app)$/iu

// A comma-separated sub-clause is only tried when the whole sentence has none
// of these words: "日本，打开记事本" works, "怎么，打开记事本？" never does.
const QUESTION_SENTENCE_RE = /怎么|如何|为什么|为啥|怎样|咋|能否|是否|是不是|可不可以|能不能|你知道|想知道|教我|吗|呢|什么|哪|谁|几|多少/u
// After comma splitting, a bare verb is not a command ("请打开，记事本").
const BARE_COMMAND_RE = /^(?:请|麻烦)?(?:打开|打开一下|启动|启动一下|运行|开启|开一下|关闭|关掉|关一下|关了|退出|结束|开|关)(?:吧|呗|呀|啊|了)?$/u
// Comma fragments that are pure wake word / greeting / courtesy / filler. They
// are dropped from comma-separated SUB-clauses only, so "Siri，打开一下微信"
// and "帮我打开笔记本，谢谢" are not hijacked by the higher-priority identity
// skill as a greeting or thanks. A whole sentence like "日本。你好。" or the
// primary "Siri，你好" is unaffected (the primary candidate keeps them).
const FILLER_SEGMENT_RE = /^(?:siri|hisiri|heysiri|hellosiri|hi|hello|hey|ok|okay|嗨|嗨siri|嘿siri|哈喽|哈啰|你好|您好|你好siri|早上好|早安|上午好|中午好|下午好|晚上好|嗯|呃|额|那个|这个|喂|哎|诶|唉|谢谢|谢谢你|谢啦|谢了|多谢|感谢|感谢你|thanks|thankyou|thx|好吗|好不好|可以吗|行吗|行不行|好的|好吧|行|可以|对了|然后|那|那就|那么|好了|好啦|行吧|嗯哼|please)$/iu
// URL-ish tokens whose internal ? ! ; are URL syntax, not sentence endings.
const URL_TOKEN_RE = /(?:https?:\/\/|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?:[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+)?/gi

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
 * With `{ polite: false }` the 请/帮我/可以/能不能… prefixes are kept, which
 * lets identity.skill recognize capability questions such as
 * "你能不能打开电脑上的程序吗" before they get stripped.
 */
function prepareText(input, options = {}) {
  const polite = !options || options.polite !== false
  let text = cleanText(input)
  for (let i = 0; i < 6; i += 1) {
    const before = text
    text = text.replace(LEADING_NOISE, '').trim()
    const thanks = text.match(THANKS_SUFFIX)
    if (thanks && thanks[1] && thanks[1].trim()) text = thanks[1].trim()
    const greeting = text.match(GREETING_PREFIX)
    if (greeting && text.length > greeting[0].length) text = text.slice(greeting[0].length).trim()
    text = text.replace(DISCOURSE_PREFIX, '').trim()
    const wake = text.match(WAKE_WORD)
    if (wake && text.length > wake[0].length) text = text.slice(wake[0].length).trim()
    if (polite) {
      text = text.replace(POLITE_PREFIX, '').trim()
      text = text.replace(YOU_COMMAND_PREFIX, '').trim()
    }
    text = text.replace(TRAILING_PUNCT, '').trim()
    if (text === before) break
  }
  return text.replace(/\s+/gu, ' ').trim()
}

/**
 * Ordered candidate clauses for one noisy transcript.
 *
 * - Splits on 。！？；!?; and newlines; an ASCII "." is a boundary only before
 *   whitespace or a CJK character, so "打开 github.com" and URLs stay intact.
 * - Every sentence contributes its cleaned whole-clause candidate first.
 * - Comma/、 sub-clauses are added only when the sentence has no question
 *   words, and bare command verbs from such splits are dropped.
 * - All candidates still go through prepareText (wake word repeats, fillers,
 *   polite prefixes, "好吗/谢谢" tails, leading "那就/然后").
 */
function commandCandidates(rawText, options = {}) {
  // Keep CR/LF intact: a newline is a sentence boundary for ASR output like
  // "日本\n打开记事本". Only horizontal whitespace is collapsed here.
  const normalized = String(rawText ?? '')
    .normalize('NFKC')
    .replace(/[\u3000\u00a0]/gu, ' ')
    .replace(/[^\S\r\n]+/gu, ' ')
    .trim()
  if (!normalized) return []
  // Never split a sentence inside a URL: "打开 https://example.com/a?b=1#top"
  // must keep its ?b=1#top. Temporarily mask ? ! ; inside URL-ish tokens.
  const masked = normalized.replace(URL_TOKEN_RE, token => token.replace(/[!?;]/gu, ch => (ch === '!' ? '\uE001' : ch === '?' ? '\uE002' : '\uE003')))
  const withBoundaries = masked.replace(/\.(?=\s|[\u4e00-\u9fff])/gu, '。')
  const sentences = withBoundaries
    .split(/[。!?；;\n\r]+/u)
    .map(sentence => sentence.replace(/[\uE001-\uE003]/gu, ch => (ch === '\uE001' ? '!' : ch === '\uE002' ? '?' : ';')).trim())
    .filter(Boolean)

  const out = []
  const add = (value) => {
    const text = String(value ?? '').trim()
    if (text && !out.includes(text)) out.push(text)
  }

  for (const sentence of sentences) {
    add(prepareText(sentence, options))
    if (!QUESTION_SENTENCE_RE.test(sentence)) {
      for (const part of sentence.split(/[，,、]+/u)) {
        const cleaned = prepareText(part, options)
        if (!cleaned) continue
        if (BARE_COMMAND_RE.test(cleaned)) continue
        if (FILLER_SEGMENT_RE.test(cleaned.replace(/[\s,，、!！?？。.~～:：]+/gu, ''))) continue
        add(cleaned)
      }
    }
  }
  return out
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

module.exports = {
  normalizeKey,
  cleanText,
  prepareText,
  commandCandidates,
  stripTrailingParticles,
  stripAppSuffix,
  resolveNow,
}
