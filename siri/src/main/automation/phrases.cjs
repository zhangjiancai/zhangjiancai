'use strict'

/**
 * Siri 2.5 — fixed-phrase actions (pure CommonJS, no Electron dependency).
 *
 * The main process matches the user's utterance against these phrases BEFORE
 * the general automation router. A match returns an action id plus the
 * configured phrase; the main process answers with the action's reply and then
 * runs the safe local action (hide / open Siri settings / new conversation).
 *
 * Only three safe actions exist in this version, in a fixed order:
 *   hide             — after the reply, hide the whole Siri (veil + orb)
 *   openSettings     — open the Siri settings panel
 *   newConversation  — start a fresh DSH conversation
 *
 * Matching is exact after compacting (trim + lowercase + remove whitespace,
 * punctuation and symbols). An optional trailing modal particle on the INPUT
 * (吧/啦/呀/啊/嘛/哦/呗) is tolerated, e.g. "退下吧" matches "退下". The
 * particle "了" is intentionally NOT stripped: phrases such as "没事了" rely on
 * it being part of the phrase, and stripping it would turn statements like
 * "打开设置了" into commands. Legacy 了-ending hide phrases (退下了 / 拜拜了 /
 * 再见了) are therefore included in the default hide list.
 */

const PHRASE_SETTINGS_ERROR = 'PHRASE_SETTINGS_INVALID'

/** Hard limits used by validation and by the settings UI. */
const PHRASE_LIMITS = Object.freeze({
  maxLength: 24,      // characters per phrase (code points of the trimmed display text)
  maxPerAction: 24,   // phrases per action
  maxTotal: 60,       // phrases across all actions
})

// Optional trailing modal particles accepted on user input, never "了/吗/呢".
const TAIL_PARTICLES = '吧啦呀啊嘛哦呗'
const TAIL_ONLY_RE = new RegExp(`^[${TAIL_PARTICLES}]+$`, 'u')

const HIDE_DEFAULTS = Object.freeze([
  // Legacy identity.skill dismiss phrases (kept compatible).
  '退下', '你先退下', '你退下', '先退下', '退到一边',
  '你可以退下了', '你可以走了', '你走吧', '先这样',
  '没事了', '没有事了', '你先休息吧', '去休息吧', '休息吧',
  '下去吧', '下吧', '再见', '拜拜', 'byebye', 'bye', '先休息',
  // Common 了-ending forms from the old `(?:啦|了|吧)?` tail (了 is not stripped).
  '退下了', '拜拜了', '再见了',
])

const OPEN_SETTINGS_DEFAULTS = Object.freeze(['打开设置', '打开 Siri 设置', 'Siri 设置', '进入设置'])
const NEW_CONVERSATION_DEFAULTS = Object.freeze(['新对话', '开始新对话', '新会话', '重新开始', '清空对话'])

/** Frozen defaults. Arrays are fresh copies when returned from normalize/public. */
const DEFAULT_PHRASE_VALUES = Object.freeze({
  hide: HIDE_DEFAULTS,
  openSettings: OPEN_SETTINGS_DEFAULTS,
  newConversation: NEW_CONVERSATION_DEFAULTS,
})

const DEFAULT_PHRASE_REPLIES = Object.freeze({
  hide: '好的，我先退下。',
  openSettings: '好的，设置打开了。',
  newConversation: '好，我们重新开始。',
})

/** Action catalog in fixed order: hide → openSettings → newConversation. */
const PHRASE_ACTIONS = Object.freeze([
  Object.freeze({
    id: 'hide',
    label: '退下 · 隐藏助手',
    description: '应答后把整个 Siri（面板和光珠）隐藏起来；之后可以用唤醒词、托盘或渡口 DOCK 召回。',
    reply: DEFAULT_PHRASE_REPLIES.hide,
    defaults: HIDE_DEFAULTS,
  }),
  Object.freeze({
    id: 'openSettings',
    label: '打开 Siri 设置',
    description: '打开 Siri 的设置界面，调整唤醒、语音和固定短语等选项。',
    reply: DEFAULT_PHRASE_REPLIES.openSettings,
    defaults: OPEN_SETTINGS_DEFAULTS,
  }),
  Object.freeze({
    id: 'newConversation',
    label: '开始新对话',
    description: '结束当前话题，和 Siri 从一段新的对话重新开始。',
    reply: DEFAULT_PHRASE_REPLIES.newConversation,
    defaults: NEW_CONVERSATION_DEFAULTS,
  }),
])

const PHRASE_ACTION_IDS = Object.freeze(PHRASE_ACTIONS.map(action => action.id))
const PHRASE_ACTION_BY_ID = Object.freeze(Object.fromEntries(PHRASE_ACTIONS.map(action => [action.id, action])))

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function phraseError(message) {
  const error = new Error(message)
  error.code = PHRASE_SETTINGS_ERROR
  return error
}

/**
 * Canonical form used for dedupe and matching:
 * trim → lowercase → remove whitespace, punctuation and symbols (keeps letters,
 * digits and CJK). E.g. "Siri 设置！" → "siri设置", "Bye-bye" → "byebye".
 */
function compactPhrase(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

function charLength(value) {
  return Array.from(String(value ?? '')).length
}

function shortForError(phrase) {
  const chars = Array.from(String(phrase ?? ''))
  return chars.length > 16 ? `${chars.slice(0, 16).join('')}…` : chars.join('')
}

function cloneDefaults() {
  return {
    hide: [...DEFAULT_PHRASE_VALUES.hide],
    openSettings: [...DEFAULT_PHRASE_VALUES.openSettings],
    newConversation: [...DEFAULT_PHRASE_VALUES.newConversation],
  }
}

function unwrapSource(raw) {
  // Accept either the values object itself or a `{ values: {...} }` wrapper
  // (publicPhraseSettings' output also works as input).
  if (isPlainObject(raw) && Object.prototype.hasOwnProperty.call(raw, 'values')
    && !PHRASE_ACTION_IDS.some(id => Object.prototype.hasOwnProperty.call(raw, id))) {
    return { wrapped: true, source: raw.values }
  }
  return { wrapped: false, source: raw }
}

/**
 * Validate / normalize phrase settings.
 *
 * Input: `{hide?, openSettings?, newConversation?}` or `{values: {...}}`.
 * Missing actions use their defaults. Unknown action keys: strict → Error,
 * non-strict → ignored. Empty arrays are allowed (the user may delete every
 * phrase for an action; the UI can restore defaults).
 *
 * strict=true throws Chinese, user-facing Errors with
 * `code === 'PHRASE_SETTINGS_INVALID'` (shown directly by the settings UI).
 * strict=false is tolerant: a non-array action falls back to its defaults and
 * invalid / duplicate / over-limit entries are skipped, never throwing.
 *
 * Returns a fresh object with fresh arrays (display text trimmed, order and
 * internal spacing/case preserved; dedupe is by `compactPhrase`).
 */
function normalizePhraseSettings(raw, options = {}) {
  const strict = !!(options && options.strict === true)
  const { wrapped, source } = unwrapSource(raw)

  if (!isPlainObject(source)) {
    if (strict) {
      throw phraseError(wrapped
        ? '短语设置的 values 必须是按动作分组的对象。'
        : '短语设置格式不正确，需要按动作提供短语列表。')
    }
    return cloneDefaults()
  }

  if (strict) {
    for (const key of Object.keys(source)) {
      if (!Object.prototype.hasOwnProperty.call(PHRASE_ACTION_BY_ID, key)) {
        throw phraseError(`未知的动作“${key}”。只支持 ${PHRASE_ACTION_IDS.join('、')}。`)
      }
    }
  }

  const result = {}
  const seen = new Map() // canonical phrase -> { actionId, actionLabel }
  let total = 0

  for (const action of PHRASE_ACTIONS) {
    const hasOwn = Object.prototype.hasOwnProperty.call(source, action.id) && source[action.id] !== undefined
    const rawList = hasOwn ? source[action.id] : action.defaults

    if (strict) {
      if (!Array.isArray(rawList)) {
        throw phraseError(`“${action.label}”的短语必须是列表。`)
      }
      if (rawList.length > PHRASE_LIMITS.maxPerAction) {
        throw phraseError(`“${action.label}”最多填写 ${PHRASE_LIMITS.maxPerAction} 条短语。`)
      }
      const accepted = []
      for (const item of rawList) {
        if (typeof item !== 'string') {
          throw phraseError(`“${action.label}”的短语必须是文字。`)
        }
        const trimmed = item.trim()
        if (!trimmed) {
          throw phraseError(`“${action.label}”里有空白短语，请填写内容。`)
        }
        if (charLength(trimmed) > PHRASE_LIMITS.maxLength) {
          throw phraseError(`“${action.label}”的短语“${shortForError(trimmed)}”超过 ${PHRASE_LIMITS.maxLength} 个字，请精简。`)
        }
        const key = compactPhrase(trimmed)
        if (!key) {
          throw phraseError(`“${action.label}”的短语“${shortForError(trimmed)}”不能只有标点或符号，请填写文字。`)
        }
        const previous = seen.get(key)
        if (previous) {
          if (previous.actionId === action.id) {
            throw phraseError(`短语“${shortForError(trimmed)}”在“${action.label}”里重复了，请只保留一条。`)
          }
          throw phraseError(`短语“${shortForError(trimmed)}”同时出现在“${previous.actionLabel}”和“${action.label}”里，请只保留一个。`)
        }
        if (total + accepted.length >= PHRASE_LIMITS.maxTotal) {
          throw phraseError(`全部动作合计最多 ${PHRASE_LIMITS.maxTotal} 条短语，请删减一些。`)
        }
        seen.set(key, { actionId: action.id, actionLabel: action.label })
        accepted.push(trimmed)
      }
      result[action.id] = accepted
      total += accepted.length
    } else {
      const rawIsArray = Array.isArray(rawList)
      const accepted = []
      let hadValid = false
      const accept = (item) => {
        if (typeof item !== 'string') return
        const trimmed = item.trim()
        if (!trimmed) return
        if (charLength(trimmed) > PHRASE_LIMITS.maxLength) return
        const key = compactPhrase(trimmed)
        if (!key) return
        hadValid = true
        if (seen.has(key)) return
        if (accepted.length >= PHRASE_LIMITS.maxPerAction) return
        if (total + accepted.length >= PHRASE_LIMITS.maxTotal) return
        seen.set(key, { actionId: action.id, actionLabel: action.label })
        accepted.push(trimmed)
      }
      for (const item of (rawIsArray ? rawList : action.defaults)) accept(item)
      // A non-empty array where not a single entry was usable (corrupt/old data)
      // falls back to defaults instead of silently disabling the action. An
      // explicit empty array stays empty (the user may clear every phrase).
      if (rawIsArray && rawList.length > 0 && !hadValid) {
        accepted.length = 0
        for (const item of action.defaults) accept(item)
      }
      result[action.id] = accepted
      total += accepted.length
    }
  }

  return result
}

/**
 * Public settings payload for the renderer / getSettings:
 *   { values: {hide, openSettings, newConversation},
 *     actions: [{id, label, description, reply, defaults, phrases}, ...] }
 * Every array is a fresh copy; defaults can never be mutated through it.
 */
function publicPhraseSettings(values) {
  const clean = normalizePhraseSettings(values, { strict: false })
  return {
    values: {
      hide: [...clean.hide],
      openSettings: [...clean.openSettings],
      newConversation: [...clean.newConversation],
    },
    actions: PHRASE_ACTIONS.map(action => ({
      id: action.id,
      label: action.label,
      description: action.description,
      reply: action.reply,
      defaults: [...action.defaults],
      phrases: [...clean[action.id]],
    })),
  }
}

/**
 * Fixed whole-utterance match against the configured phrases.
 *
 * Returns `{ actionId, phrase }` (phrase = the configured display text that
 * matched) or null. No fuzzy/substring matching. The input accepts extra
 * trailing modal particles (吧/啦/呀/啊/嘛/哦/呗) after a configured phrase.
 */
function matchPhraseAction(text, valuesOrSettings) {
  const compact = compactPhrase(text)
  if (!compact) return null

  const values = normalizePhraseSettings(valuesOrSettings, { strict: false })
  for (const action of PHRASE_ACTIONS) {
    const phrases = Array.isArray(values[action.id]) ? values[action.id] : []
    for (const phrase of phrases) {
      const key = compactPhrase(phrase)
      if (!key) continue
      if (compact === key) return { actionId: action.id, phrase }
      if (compact.length > key.length && compact.startsWith(key) && TAIL_ONLY_RE.test(compact.slice(key.length))) {
        return { actionId: action.id, phrase }
      }
    }
  }
  return null
}

/** Look up frozen action metadata by id; null for unknown ids. */
function getPhraseAction(actionId) {
  return Object.prototype.hasOwnProperty.call(PHRASE_ACTION_BY_ID, actionId) ? PHRASE_ACTION_BY_ID[actionId] : null
}

module.exports = {
  PHRASE_ACTION_IDS,
  PHRASE_ACTIONS,
  PHRASE_ACTION_BY_ID,
  DEFAULT_PHRASE_VALUES,
  DEFAULT_PHRASE_REPLIES,
  PHRASE_LIMITS,
  PHRASE_SETTINGS_ERROR,
  normalizePhraseSettings,
  publicPhraseSettings,
  matchPhraseAction,
  getPhraseAction,
  compactPhrase,
}
