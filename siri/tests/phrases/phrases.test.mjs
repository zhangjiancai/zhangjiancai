import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const P = require('../../src/main/automation/phrases.cjs')
const {
  PHRASE_ACTION_IDS, PHRASE_ACTIONS, PHRASE_ACTION_BY_ID,
  DEFAULT_PHRASE_VALUES, DEFAULT_PHRASE_REPLIES, PHRASE_LIMITS, PHRASE_SETTINGS_ERROR,
  normalizePhraseSettings, publicPhraseSettings, matchPhraseAction, getPhraseAction, compactPhrase,
} = P

const DEFAULTS = {
  hide: [...DEFAULT_PHRASE_VALUES.hide],
  openSettings: [...DEFAULT_PHRASE_VALUES.openSettings],
  newConversation: [...DEFAULT_PHRASE_VALUES.newConversation],
}

const uniquePhrases = (prefix, count, width = 2) => Array.from({ length: count }, (_, i) => `${prefix}${String(i + 1).padStart(width, '0')}`)
const cloneDefaults = () => ({ hide: [...DEFAULTS.hide], openSettings: [...DEFAULTS.openSettings], newConversation: [...DEFAULTS.newConversation] })
const assertInvalid = (fn, pattern) => {
  assert.throws(fn, (error) => {
    assert.equal(error.code, PHRASE_SETTINGS_ERROR)
    assert.match(error.message, /[\u4e00-\u9fff]/, 'message must be Chinese')
    if (pattern) assert.match(error.message, pattern)
    return true
  })
}

test('catalog: fixed action order, labels, replies, frozen defaults and limits', () => {
  assert.deepEqual(PHRASE_ACTION_IDS, ['hide', 'openSettings', 'newConversation'])
  assert.ok(Object.isFrozen(PHRASE_ACTION_IDS))
  assert.ok(Array.isArray(PHRASE_ACTIONS))
  assert.equal(PHRASE_ACTIONS.length, 3)
  assert.deepEqual(PHRASE_ACTIONS.map(action => action.id), [...PHRASE_ACTION_IDS])
  for (const action of PHRASE_ACTIONS) {
    assert.ok(Object.isFrozen(action))
    assert.equal(typeof action.label, 'string')
    assert.equal(typeof action.description, 'string')
    assert.ok(action.description.length > 8)
    assert.equal(action.reply, DEFAULT_PHRASE_REPLIES[action.id])
    assert.equal(action.defaults, DEFAULT_PHRASE_VALUES[action.id])
    assert.ok(Object.isFrozen(action.defaults))
    assert.ok(Array.isArray(action.defaults) && action.defaults.length > 0)
    assert.equal(getPhraseAction(action.id), action)
    assert.equal(PHRASE_ACTION_BY_ID[action.id], action)
  }
  assert.equal(getPhraseAction('nope'), null)

  const hide = PHRASE_ACTIONS.find(action => action.id === 'hide')
  assert.equal(hide.label, '退下 · 隐藏助手')
  assert.match(hide.description, /隐藏/)
  assert.match(hide.description, /唤醒|托盘|DOCK|召回/)
  assert.equal(PHRASE_ACTIONS.find(action => action.id === 'openSettings').label, '打开 Siri 设置')
  assert.equal(PHRASE_ACTIONS.find(action => action.id === 'newConversation').label, '开始新对话')

  assert.deepEqual(DEFAULT_PHRASE_REPLIES, {
    hide: '好的，我先退下。',
    openSettings: '好的，设置打开了。',
    newConversation: '好，我们重新开始。',
  })
  assert.ok(Object.isFrozen(DEFAULT_PHRASE_REPLIES))
  assert.ok(Object.isFrozen(DEFAULT_PHRASE_VALUES))
  for (const id of PHRASE_ACTION_IDS) {
    assert.ok(Object.isFrozen(DEFAULT_PHRASE_VALUES[id]))
    assert.ok(Array.isArray(DEFAULT_PHRASE_VALUES[id]))
    assert.ok(DEFAULT_PHRASE_VALUES[id].length <= PHRASE_LIMITS.maxPerAction)
  }
  assert.deepEqual(PHRASE_LIMITS, { maxLength: 24, maxPerAction: 24, maxTotal: 60 })

  const allDefaults = PHRASE_ACTION_IDS.flatMap(id => DEFAULT_PHRASE_VALUES[id])
  assert.ok(allDefaults.length <= 60, `defaults total ${allDefaults.length}`)
  assert.equal(DEFAULTS.hide.length, 24)
  assert.deepEqual(DEFAULTS.openSettings, ['打开设置', '打开 Siri 设置', 'Siri 设置', '进入设置'])
  assert.deepEqual(DEFAULTS.newConversation, ['新对话', '开始新对话', '新会话', '重新开始', '清空对话'])

  // Frozen: external mutation must not reach the defaults.
  assert.throws(() => { DEFAULT_PHRASE_VALUES.hide.push('hack') }, TypeError)
  assert.throws(() => { DEFAULT_PHRASE_VALUES.hide[0] = 'hack' }, TypeError)
  assert.throws(() => { DEFAULT_PHRASE_REPLIES.hide = 'hack' }, TypeError)
  assert.equal(DEFAULT_PHRASE_VALUES.hide[0], '退下')
  assert.equal(DEFAULT_PHRASE_REPLIES.hide, '好的，我先退下。')

  // normalize returns fresh arrays, never the frozen defaults themselves.
  const normalized = normalizePhraseSettings(undefined)
  assert.notEqual(normalized.hide, DEFAULT_PHRASE_VALUES.hide)
  normalized.hide.push('临时')
  assert.equal(DEFAULT_PHRASE_VALUES.hide.includes('临时'), false)
})

test('publicPhraseSettings exposes the fixed UI shape with copies of values/defaults', () => {
  const view = publicPhraseSettings()
  assert.deepEqual(Object.keys(view).sort(), ['actions', 'values'])
  assert.deepEqual(view.values, DEFAULTS)
  assert.equal(view.actions.length, 3)
  for (const action of view.actions) {
    assert.deepEqual(Object.keys(action).sort(), ['defaults', 'description', 'id', 'label', 'phrases', 'reply'])
    assert.deepEqual(action.defaults, DEFAULTS[action.id])
    assert.deepEqual(action.phrases, DEFAULTS[action.id])
    assert.equal(action.reply, DEFAULT_PHRASE_REPLIES[action.id])
    assert.notEqual(action.defaults, DEFAULT_PHRASE_VALUES[action.id])
    assert.notEqual(action.phrases, view.values[action.id])
  }

  // Custom values: view reflects them and keeps defaults separately for "restore defaults".
  const custom = { hide: ['下班了'], openSettings: ['配置', '设置面板'], newConversation: [] }
  const customView = publicPhraseSettings(custom)
  assert.deepEqual(customView.values, { hide: ['下班了'], openSettings: ['配置', '设置面板'], newConversation: [] })
  const hide = customView.actions.find(action => action.id === 'hide')
  assert.deepEqual(hide.phrases, ['下班了'])
  assert.deepEqual(hide.defaults, DEFAULTS.hide)
  assert.equal(hide.phrases.includes('退下'), false)
  assert.deepEqual(customView.actions.find(action => action.id === 'newConversation').phrases, [])

  // Wrapper input and public-output-as-input are both accepted.
  assert.deepEqual(publicPhraseSettings({ values: custom }).values, customView.values)
  assert.deepEqual(publicPhraseSettings(customView).values, customView.values)

  // Mutating any returned/viewed array must not affect defaults or later calls.
  customView.values.hide.push('坏数据')
  hide.defaults.push('坏数据')
  customView.actions[1].phrases.push('坏数据')
  assert.deepEqual(publicPhraseSettings().values, DEFAULTS)
  assert.deepEqual(publicPhraseSettings(custom).values.hide, ['下班了'])
  assert.deepEqual(publicPhraseSettings(custom).values.openSettings, ['配置', '设置面板'])
})

test('normalizePhraseSettings: defaults, partial values, trimming, display preservation, empty arrays', () => {
  for (const raw of [undefined, null, {}, [], 'oops', 42, true]) {
    assert.deepEqual(normalizePhraseSettings(raw), DEFAULTS)
  }
  // Partial input: missing actions use defaults (both modes).
  assert.deepEqual(normalizePhraseSettings({ hide: ['下班了'] }), { ...cloneDefaults(), hide: ['下班了'] })
  assert.deepEqual(normalizePhraseSettings({ hide: ['下班了'] }, { strict: true }), { ...cloneDefaults(), hide: ['下班了'] })
  // Wrapper.
  assert.deepEqual(normalizePhraseSettings({ values: { openSettings: ['配置'] } }, { strict: true }), { ...cloneDefaults(), openSettings: ['配置'] })

  // Trimmed for display but internal spacing / case / punctuation kept as typed.
  const trimmed = normalizePhraseSettings({ hide: ['  Siri 下班了！  '], openSettings: [' 打开   设置 '], newConversation: ['  New Chat  '] }, { strict: true })
  assert.deepEqual(trimmed.hide, ['Siri 下班了！'])
  assert.deepEqual(trimmed.openSettings, ['打开   设置'])
  assert.deepEqual(trimmed.newConversation, ['New Chat'])

  // Empty arrays are explicitly allowed (user may clear every phrase).
  const empty = normalizePhraseSettings({ hide: [], openSettings: [], newConversation: [] }, { strict: true })
  assert.deepEqual(empty, { hide: [], openSettings: [], newConversation: [] })
  assert.equal(matchPhraseAction('退下', empty), null)
  assert.equal(matchPhraseAction('打开设置', empty), null)

  // Non-strict must not mutate the caller's arrays.
  const input = { hide: [' 自定义退下 '] }
  const out = normalizePhraseSettings(input)
  out.hide.push('改返回')
  assert.deepEqual(input, { hide: [' 自定义退下 '] })
  assert.deepEqual(normalizePhraseSettings(input).hide, ['自定义退下'])
})

test('strict validation: root / unknown keys / non-array / non-string errors are Chinese with stable code', () => {
  assertInvalid(() => normalizePhraseSettings(null, { strict: true }))
  assertInvalid(() => normalizePhraseSettings('oops', { strict: true }))
  assertInvalid(() => normalizePhraseSettings([], { strict: true }))
  assertInvalid(() => normalizePhraseSettings({ values: 'oops' }, { strict: true }), /values/)
  assertInvalid(() => normalizePhraseSettings({ hack: [] }, { strict: true }), /未知的动作“hack”/)
  assertInvalid(() => normalizePhraseSettings({ hide: '退下' }, { strict: true }), /“退下 · 隐藏助手”.*列表/)
  assertInvalid(() => normalizePhraseSettings({ openSettings: {} }, { strict: true }), /“打开 Siri 设置”.*列表/)
  assertInvalid(() => normalizePhraseSettings({ newConversation: null }, { strict: true }), /“开始新对话”.*列表/)
  assertInvalid(() => normalizePhraseSettings({ hide: [42] }, { strict: true }), /必须是文字/)
  assertInvalid(() => normalizePhraseSettings({ hide: [null] }, { strict: true }), /必须是文字/)
  assertInvalid(() => normalizePhraseSettings({ hide: ['退下', {}] }, { strict: true }), /必须是文字/)

  // Strict must not mutate raw either.
  const raw = { hide: [' 自定义 '] }
  normalizePhraseSettings(raw, { strict: true })
  assert.deepEqual(raw, { hide: [' 自定义 '] })
})

test('strict validation: blank, punctuation-only, length and count limits', () => {
  assertInvalid(() => normalizePhraseSettings({ hide: [''] }, { strict: true }), /空白短语/)
  assertInvalid(() => normalizePhraseSettings({ hide: ['   ', '\t'] }, { strict: true }), /空白短语/)
  for (const junk of ['!!!', '。。。', '——', '…', '✨', '   !!!   ', '...?!']) {
    assertInvalid(() => normalizePhraseSettings({ hide: [junk] }, { strict: true }), /标点|符号/)
  }
  // 24 code points is OK; 25 is rejected (length is measured on trimmed display text).
  const ok24 = '甲'.repeat(24)
  const bad25 = '甲'.repeat(25)
  assert.deepEqual(normalizePhraseSettings({ hide: [ok24] }, { strict: true }).hide, [ok24])
  assertInvalid(() => normalizePhraseSettings({ hide: [bad25] }, { strict: true }), /超过 24 个字/)
  assertInvalid(() => normalizePhraseSettings({ hide: ['短'.repeat(10) + '，' + '长'.repeat(15)] }, { strict: true }), /超过 24/)
  // A valid 24-char phrase with surrounding whitespace is fine (trim before count).
  assert.deepEqual(normalizePhraseSettings({ hide: [`   ${ok24}   `] }, { strict: true }).hide, [ok24])

  // Per action: 24 allowed, 25 rejected.
  const list24 = uniquePhrases('短语', 24)
  const list25 = uniquePhrases('短语', 25)
  assert.equal(normalizePhraseSettings({ hide: list24, openSettings: [], newConversation: [] }, { strict: true }).hide.length, 24)
  assertInvalid(() => normalizePhraseSettings({ hide: list25, openSettings: [], newConversation: [] }, { strict: true }), /最多填写 24 条/)

  // Total across actions: 60 allowed, 61 rejected (all canonical-unique).
  const hide = uniquePhrases('隐藏', 24)
  const settings = uniquePhrases('设置', 24)
  const conv12 = uniquePhrases('会话', 12)
  assert.equal(normalizePhraseSettings({ hide, openSettings: settings, newConversation: conv12 }, { strict: true }).newConversation.length, 12)
  assertInvalid(() => normalizePhraseSettings({ hide, openSettings: settings, newConversation: uniquePhrases('会话', 13) }, { strict: true }), /合计最多 60 条/)
})

test('strict validation: duplicate / cross-action conflicts / case-punctuation canonicalization', () => {
  assertInvalid(() => normalizePhraseSettings({ hide: ['退下', '退下'] }, { strict: true }), /在“退下 · 隐藏助手”里重复/)
  assertInvalid(() => normalizePhraseSettings({ hide: ['退下', ' 退下！ '] }, { strict: true }), /重复/)
  assertInvalid(() => normalizePhraseSettings({ hide: ['Bye', 'bye！！'] }, { strict: true }), /重复/)
  assertInvalid(() => normalizePhraseSettings({ hide: ['Siri 设置', 'siri设置'] }, { strict: true }), /重复/)
  assertInvalid(() => normalizePhraseSettings({ openSettings: ['打开 设置', '打开设置吧', '打开设置'] }, { strict: true }), /重复/)

  // Cross-action conflict: reported with both action labels and the phrase.
  assert.throws(
    () => normalizePhraseSettings({ hide: ['新对话'] }, { strict: true }),
    (error) => error.code === PHRASE_SETTINGS_ERROR
      && /新对话/.test(error.message)
      && /退下 · 隐藏助手/.test(error.message)
      && /开始新对话/.test(error.message)
      && /同时出现/.test(error.message),
  )
  assertInvalid(
    () => normalizePhraseSettings({ hide: ['配置'], openSettings: ['配置'], newConversation: [] }, { strict: true }),
    /同时出现.*退下 · 隐藏助手.*打开 Siri 设置|同时出现/,
  )
})

test('non-strict mode: corrupt/unknown values fall back safely; caps and duplicates are skipped', () => {
  // Unknown keys ignored, valid action kept.
  assert.deepEqual(normalizePhraseSettings({ hack: ['x'], hide: ['下班了'] }), { ...cloneDefaults(), hide: ['下班了'] })
  // Non-array action falls back to defaults; other actions unaffected.
  assert.deepEqual(normalizePhraseSettings({ hide: '坏数据', openSettings: ['配置'], newConversation: [] }), {
    hide: DEFAULTS.hide,
    openSettings: ['配置'],
    newConversation: [],
  })
  // Invalid entries are skipped; valid ones survive.
  assert.deepEqual(normalizePhraseSettings({ hide: [42, '', '   ', '!!!', '甲'.repeat(25), '退下', '退下！', '自定义'], openSettings: [], newConversation: [] }).hide, ['退下', '自定义'])
  // A non-empty array with no usable entries falls back to defaults instead of disabling the action.
  assert.deepEqual(normalizePhraseSettings({ hide: [42, '', '!!!', '甲'.repeat(25)], openSettings: [], newConversation: [] }).hide, DEFAULTS.hide)
  // An explicit empty array stays empty.
  assert.deepEqual(normalizePhraseSettings({ hide: [], openSettings: [], newConversation: [] }).hide, [])

  // Cross-action duplicate: earlier action keeps it, later action drops it.
  const cross = normalizePhraseSettings({ hide: ['新对话', '下班了'], openSettings: [], newConversation: ['新对话', '开始新对话', '新会话'] })
  assert.deepEqual(cross.hide, ['新对话', '下班了'])
  assert.deepEqual(cross.newConversation, ['开始新对话', '新会话'])
  // Missing action whose defaults collide with earlier custom values: duplicates dropped.
  const missing = normalizePhraseSettings({ hide: ['新对话'] })
  assert.deepEqual(missing.newConversation, DEFAULTS.newConversation.filter(item => item !== '新对话'))
  assert.ok(missing.newConversation.includes('开始新对话'))

  // Caps are enforced by truncation, never throwing.
  const big = normalizePhraseSettings({
    hide: uniquePhrases('隐藏', 30),
    openSettings: uniquePhrases('设置', 30),
    newConversation: uniquePhrases('会话', 30),
  })
  assert.equal(big.hide.length, 24)
  assert.equal(big.openSettings.length, 24)
  assert.equal(big.newConversation.length, 12)
  assert.equal(big.hide.length + big.openSettings.length + big.newConversation.length, 60)
  assert.equal(big.hide[0], '隐藏01')
  assert.equal(big.hide[23], '隐藏24')
})

test('matchPhraseAction: legacy dismiss variants all hit hide (including particles and 了 forms)', () => {
  const legacyBases = [
    '退下', '你先退下', '你退下', '先退下', '退到一边', '你可以退下了', '你可以走了', '你走吧',
    '先这样', '没事了', '没有事了', '你先休息吧', '去休息吧', '休息吧', '下去吧', '下吧',
    '再见', '拜拜', 'byebye', 'bye', '先休息', '退下了', '拜拜了', '再见了',
  ]
  for (const phrase of legacyBases) {
    const hit = matchPhraseAction(phrase, DEFAULTS)
    assert.deepEqual(hit, { actionId: 'hide', phrase }, phrase)
  }
  // Tail particles requested by the spec: 吧 / 啦 / 呀 / 啊 / 嘛 / 哦 / 呗, and combinations.
  const particles = ['吧', '啦', '呀', '啊', '嘛', '哦', '呗']
  for (const particle of particles) {
    assert.equal(matchPhraseAction(`退下${particle}`, DEFAULTS)?.actionId, 'hide', `退下${particle}`)
    assert.equal(matchPhraseAction(`先这样${particle}`, DEFAULTS)?.actionId, 'hide', `先这样${particle}`)
  }
  for (const phrase of [
    '退下吧', '先这样吧', '拜拜啦', '先休息吧', '先休息呀', '先休息啦', '你可以走了', '没事了', '再见啦',
    '退下了吧', '先休息吧啦', '拜拜啦！', '没事了呀', '你可以走了吧', '再见了哦', '退 下 吧', '退下！！！',
    '……退下……', '拜拜呀', 'byebye啦', 'Bye-bye', 'Bye Bye!', 'BYE', 'B Y E',
  ]) {
    const hit = matchPhraseAction(phrase, DEFAULTS)
    assert.equal(hit?.actionId, 'hide', phrase)
    assert.equal(typeof hit.phrase, 'string')
    assert.ok(DEFAULTS.hide.includes(hit.phrase), `${phrase} -> ${hit.phrase}`)
  }
  // '了' is not a generic optional tail (defaults cover the common 了 forms).
  assert.equal(matchPhraseAction('先休息了', DEFAULTS), null)
  assert.equal(matchPhraseAction('先这样了', DEFAULTS), null)
  assert.equal(matchPhraseAction('拜拜了吧', DEFAULTS)?.actionId, 'hide') // 拜拜了 + 吧
  assert.equal(matchPhraseAction('没事了了', DEFAULTS), null)
})

test('matchPhraseAction: openSettings / newConversation defaults, English case, spaces and punctuation', () => {
  const cases = [
    ['打开设置', 'openSettings'],
    ['打开 Siri 设置', 'openSettings'],
    ['Siri 设置', 'openSettings'],
    ['进入设置', 'openSettings'],
    ['Siri 设置！', 'openSettings'],
    ['siri设置', 'openSettings'],
    ['打开siri设置！', 'openSettings'],
    ['  打开   SIRI   设置  ', 'openSettings'],
    ['进入设置吧', 'openSettings'],
    ['打开设置呀', 'openSettings'],
    ['新对话', 'newConversation'],
    ['开始新对话', 'newConversation'],
    ['新会话', 'newConversation'],
    ['重新开始', 'newConversation'],
    ['清空对话', 'newConversation'],
    ['新对话吧', 'newConversation'],
    ['重新开始！', 'newConversation'],
    ['清 空 对 话', 'newConversation'],
    ['新 对 话 吧', 'newConversation'],
  ]
  for (const [text, actionId] of cases) {
    const hit = matchPhraseAction(text, DEFAULTS)
    assert.equal(hit?.actionId, actionId, `${text} -> ${JSON.stringify(hit)}`)
    assert.ok(DEFAULTS[actionId].includes(hit.phrase), `${text} -> ${hit.phrase}`)
    assert.deepEqual(Object.keys(hit).sort(), ['actionId', 'phrase'])
  }

  // Custom English phrase: case-insensitive, punctuation/space-insensitive on input.
  const custom = normalizePhraseSettings({ openSettings: ['Open Config'], newConversation: ['New Chat'], hide: [] }, { strict: true })
  assert.deepEqual(matchPhraseAction('open config!!!', custom), { actionId: 'openSettings', phrase: 'Open Config' })
  assert.deepEqual(matchPhraseAction('  OPEN   CONFIG  ', custom), { actionId: 'openSettings', phrase: 'Open Config' })
  assert.deepEqual(matchPhraseAction('new chat~', custom), { actionId: 'newConversation', phrase: 'New Chat' })
  assert.equal(matchPhraseAction('open configs', custom), null)
  assert.equal(matchPhraseAction('open', custom), null)
  assert.equal(matchPhraseAction('config', custom), null)
})

test('matchPhraseAction: no fuzzy/substring matching and statements are left alone', () => {
  const notMatched = [
    '打开', '打开设', '打开设置了', '打开设置窗口', '打开设置一下吧', '我要打开设置', '请打开设置', '能不能打开设置吗', '打开设置是什么意思',
    '新对话了', '新对话呢', '新对话吗', '我要新对话',
    '再见吧你', '拜拜再见', '退下吧你', '你可以走', '先休息了吗', '退下了了', '我想退下',
    '随便聊聊', '今天天气怎么样', '打开记事本', '关闭设置', '设置', '对话', '开始', 'Open Configs',
  ]
  for (const text of notMatched) {
    assert.equal(matchPhraseAction(text, DEFAULTS), null, `${text} must not match`)
  }
  // Configured phrase + allowed tail particles DOES match (not a substring match).
  assert.equal(matchPhraseAction('开始新对话吧啦', DEFAULTS)?.actionId, 'newConversation')
  assert.equal(matchPhraseAction('没事了啦啊', DEFAULTS)?.actionId, 'hide')

  // empty / punctuation-only / non-string inputs never match or throw.
  for (const input of ['', '   ', '！！！', '……', null, undefined, 42, {}, []]) {
    assert.equal(matchPhraseAction(input, DEFAULTS), null, String(input))
  }
  // No values -> defaults are used.
  assert.equal(matchPhraseAction('退下')?.actionId, 'hide')
  assert.equal(matchPhraseAction('打开设置')?.actionId, 'openSettings')
  // Corrupt values fall back leniently, never throw or partially substring-match.
  assert.equal(matchPhraseAction('退下', { hide: '坏数据' })?.actionId, 'hide')
  assert.equal(matchPhraseAction('退下', null)?.actionId, 'hide')
  assert.equal(matchPhraseAction('打开设置', { hide: ['新对话'], openSettings: [], newConversation: [] }), null)
})

test('matchPhraseAction: custom phrases add/remove/reorder; wrapper/public settings accepted', () => {
  const custom = {
    hide: ['下班了', '退下吧'], // custom phrase may itself end in a particle
    openSettings: ['配置', '设置面板'],
    newConversation: ['重开'],
  }
  assert.deepEqual(matchPhraseAction('下班了！', custom), { actionId: 'hide', phrase: '下班了' })
  assert.deepEqual(matchPhraseAction('下班了吧', custom), { actionId: 'hide', phrase: '下班了' })
  assert.equal(matchPhraseAction('退下', custom), null) // defaults replaced by custom list
  assert.equal(matchPhraseAction('打开设置', custom), null)
  assert.deepEqual(matchPhraseAction('退下吧呀', custom), { actionId: 'hide', phrase: '退下吧' })
  assert.deepEqual(matchPhraseAction('退下吧', custom), { actionId: 'hide', phrase: '退下吧' })
  assert.equal(matchPhraseAction('退下', custom), null)
  assert.deepEqual(matchPhraseAction('配置吧', custom), { actionId: 'openSettings', phrase: '配置' })
  assert.deepEqual(matchPhraseAction('设置面板', custom), { actionId: 'openSettings', phrase: '设置面板' })
  assert.deepEqual(matchPhraseAction('重开', custom), { actionId: 'newConversation', phrase: '重开' })

  // Wrapper and public view both work.
  assert.equal(matchPhraseAction('下班了', { values: custom })?.actionId, 'hide')
  assert.equal(matchPhraseAction('配置', publicPhraseSettings(custom))?.actionId, 'openSettings')

  // Remove a phrase -> no longer matches; reorder -> same action with the reordered phrase list.
  const removed = normalizePhraseSettings({ ...custom, openSettings: ['设置面板'] }, { strict: true })
  assert.equal(matchPhraseAction('配置', removed), null)
  assert.equal(matchPhraseAction('设置面板', removed)?.actionId, 'openSettings')

  const reordered = { ...custom, hide: ['退下吧', '下班了'] }
  assert.deepEqual(matchPhraseAction('下班了', reordered), { actionId: 'hide', phrase: '下班了' })
  assert.deepEqual(matchPhraseAction('退下吧', reordered), { actionId: 'hide', phrase: '退下吧' })
  assert.deepEqual(matchPhraseAction('退下', reordered), null)

  // Adding a phrase after normalize works via a new values object; source not mutated.
  const values = normalizePhraseSettings(custom, { strict: true })
  const extended = { ...values, newConversation: [...values.newConversation, '再来一局'] }
  assert.deepEqual(matchPhraseAction('再来一局吧', extended), { actionId: 'newConversation', phrase: '再来一局' })
  assert.equal(matchPhraseAction('再来一局', values), null)
  assert.deepEqual(custom.newConversation, ['重开'])

  // Cross-action movement: move "打开设置" from openSettings to hide.
  const moved = {
    hide: ['打开设置', '退下'],
    openSettings: ['配置'],
    newConversation: ['新对话'],
  }
  assert.deepEqual(matchPhraseAction('打开设置', moved), { actionId: 'hide', phrase: '打开设置' })

  // Empty hide list means hide phrases are off; other actions still work.
  const noHide = { hide: [], openSettings: DEFAULT_PHRASE_VALUES.openSettings, newConversation: DEFAULT_PHRASE_VALUES.newConversation }
  assert.equal(matchPhraseAction('退下', noHide), null)
  assert.equal(matchPhraseAction('打开设置', noHide)?.actionId, 'openSettings')
})

test('compactPhrase / restore defaults / replies stay speakable', () => {
  assert.equal(compactPhrase(' Siri 设置！ '), 'siri设置')
  assert.equal(compactPhrase('Bye-bye'), 'byebye')
  assert.equal(compactPhrase('打开\t设置'), '打开设置')
  assert.equal(compactPhrase('…退下…'), '退下')
  assert.equal(compactPhrase('!!!'), '')
  assert.equal(compactPhrase(null), '')

  // Restoring defaults: public view keeps defaults separately; normalize({}) is full default.
  const custom = publicPhraseSettings({ hide: ['下班了'], openSettings: [], newConversation: ['重开'] })
  assert.deepEqual(normalizePhraseSettings({}), DEFAULT_PHRASE_VALUES)
  assert.deepEqual(publicPhraseSettings({}).values, DEFAULTS)
  assert.deepEqual(publicPhraseSettings(custom.actions.reduce((acc, action) => { acc[action.id] = [...action.defaults]; return acc }, {})).values, DEFAULTS)

  // Replies are short, natural Chinese, no emoji/markdown and distinct.
  const replies = Object.values(DEFAULT_PHRASE_REPLIES)
  assert.equal(new Set(replies).size, replies.length)
  for (const reply of replies) {
    assert.ok(reply.length > 0 && reply.length <= 24)
    assert.ok(/[。！？]$/.test(reply))
    assert.ok(!/[*_`#]/.test(reply))
    assert.ok(!/\p{Extended_Pictographic}/u.test(reply))
    assert.ok(!/灵犀|Lingxi/i.test(reply))
  }
})
