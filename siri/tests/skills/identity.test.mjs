import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { makeAutomation, assertCleanReply, assertCleanData, callNames, callsOf } from './_helpers.mjs'

const require = createRequire(import.meta.url)
const { matchPhraseAction } = require('../../src/main/automation/phrases.cjs')

test('identity.skill handles greetings, self-intro, help, thanks and goodnight', async (t) => {
  const { automation, launcher, system } = makeAutomation(t)

  const greetings = ['你好', '嗨', '哈喽', 'Hello', 'Hi', '在吗', '在不在', 'Siri', 'Siri，你好', '嗨，Siri', '你好 Siri', '嗨Siri', '早上好']
  for (const phrase of greetings) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, `should handle: ${phrase}`)
    assert.equal(result.skillId, 'identity', `wrong skill for: ${phrase}`)
    assert.ok(result.answer.includes('我在') || result.answer.includes('有什么'), `greeting reply: ${result.answer}`)
    assertCleanReply(assert, result.answer)
    assertCleanData(assert, result.data)
  }

  const who = await automation.handle('你是谁')
  assert.equal(who.skillId, 'identity')
  assert.match(who.answer, /Siri/)
  assert.match(who.answer, /助手/)
  assert.match(who.answer, /DSH/)
  assert.match(who.answer, /打开或关闭电脑上的应用/)
  for (const phrase of ['你叫什么名字', '介绍一下你自己', '你是什么']) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'identity')
    assert.match(result.answer, /Siri/)
    assertCleanReply(assert, result.answer)
  }

  for (const phrase of ['你能做什么', '你会什么', '你可以做什么', '帮助', 'help', '怎么用']) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'identity')
    assert.match(result.answer, /DSH/)
    assert.match(result.answer, /回答问题和查资料/)
    assert.match(result.answer, /打开或关闭电脑上的应用/)
    assert.match(result.answer, /查时间/)
    assert.match(result.answer, /打开网站/)
    assert.match(result.answer, /搜索/)
    assert.match(result.answer, /锁屏/)
    assert.match(result.answer, /处理电脑上的事情/)
    assertCleanReply(assert, result.answer)
  }

  for (const phrase of ['谢谢', '谢谢你', '谢啦', '感谢你', 'thank you']) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'identity')
    assert.match(result.answer, /不客气/)
    assertCleanReply(assert, result.answer)
  }

  const night = await automation.handle('晚安')
  assert.equal(night.skillId, 'identity')
  assert.match(night.answer, /晚安/)
  assertCleanReply(assert, night.answer)

  // No OS or launcher calls for pure conversation.
  assert.deepEqual(callNames(launcher), [])
  assert.deepEqual(system.calls, [])
})

test('dismiss phrases are no longer handled by identity — the phrases module owns them', async (t) => {
  const { automation, launcher, system } = makeAutomation(t)
  // These used to return {kind:'dismiss', action:'hide'} from identity. In Siri
  // 2.5 the main process checks matchPhraseAction() BEFORE automation, so the
  // automation router alone must no longer answer them locally (no stale
  // identity dismissal / hide action).
  const dismissPhrases = [
    '退下', '退下吧', '你先退下', '你可以走了', '先这样吧', '再见', '拜拜',
    '先休息吧', '退下了', '拜拜啦', '再见了',
  ]
  for (const phrase of dismissPhrases) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, false, `${phrase} must not be answered locally by automation`)
    assert.notEqual(result.skillId, 'identity', phrase)
    assert.equal(result.data?.action, undefined, phrase)
    assert.equal(result.answer, undefined, phrase)
    assert.equal(matchPhraseAction(phrase)?.actionId, 'hide', `${phrase} is a fixed-phrase hide action`)
  }
  assert.deepEqual(callNames(launcher), [])
  assert.deepEqual(system.calls, [])
})

test('capability questions get an affirmative, truthful Siri+DSH introduction and never execute', async (t) => {
  const { automation, launcher, system } = makeAutomation(t)

  const capabilityPhrases = [
    '你能打开电脑上的程序吗',
    '你可以帮我开程序吗',
    '能打开电脑上的程序吗',
    '你能不能打开电脑上的程序吗',
    '你能打开应用吗',
    '你会打开网站吗',
    '你能帮我关掉程序吗',
    '你可以操作电脑吗',
  ]
  for (const phrase of capabilityPhrases) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'identity', phrase)
    assert.match(result.answer, /^能[。，]/, phrase)
    assert.match(result.answer, /DSH/, phrase)
    assert.match(result.answer, /打开或关闭电脑上的应用/, phrase)
    assert.ok(!/不能|不会|没办法|无法/.test(result.answer), `capability reply must be affirmative: ${result.answer}`)
    assertCleanReply(assert, result.answer)
    assertCleanData(assert, result.data)
  }
  // None of the capability questions may launch or lock anything.
  assert.deepEqual(callsOf(launcher, 'openApp'), [])
  assert.deepEqual(callsOf(launcher, 'openUri'), [])
  assert.deepEqual(callsOf(launcher, 'closeApp'), [])
  assert.deepEqual(system.calls, [])

  // A capability question about a SPECIFIC app is not executed either; it is a
  // question (falls back to DSH), not an order to open Notepad.
  const specific = await automation.handle('你能帮我打开记事本吗')
  assert.equal(specific.handled, false)
  assert.deepEqual(callsOf(launcher, 'openApp'), [])
})

test('identity.skill does not swallow knowledge questions or other skills', async (t) => {
  const { automation, launcher, system } = makeAutomation(t)
  const fallbackPhrases = [
    '你怎么看人工智能',
    '谢谢是什么意思',
    '今天杭州天气怎么样',
    '帮我写一首诗',
    '查一下杭州天气',
    '我叫什么名字',
    '你好，帮我介绍一下杭州',
    '再见以后还会记得我吗',
  ]
  for (const phrase of fallbackPhrases) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, false, `should fall back to DSH: ${phrase} -> ${JSON.stringify(result)}`)
  }
  assert.deepEqual(callNames(launcher), [])
  assert.deepEqual(system.calls, [])

  // Other skills still win for their own intents.
  const time = await automation.handle('现在几点')
  assert.equal(time.skillId, 'time')
  const app = await automation.handle('打开设置')
  assert.equal(app.skillId, 'app')
})

test('all identity replies avoid emoji, markdown, internal paths and the old name', async (t) => {
  const { automation } = makeAutomation(t)
  const phrases = ['你好', '你是谁', '你能做什么', '你能打开电脑上的程序吗', '谢谢', '晚安']
  for (const phrase of phrases) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true)
    assertCleanReply(assert, result.answer)
  }
})
