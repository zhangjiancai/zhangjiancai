import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeAutomation, assertCleanReply, assertCleanData, callNames } from './_helpers.mjs'

test('identity.skill handles greetings, self-intro, help, thanks, dismiss and goodnight', async (t) => {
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
    assert.match(result.answer, /打开应用/)
    assert.match(result.answer, /锁屏/)
    assertCleanReply(assert, result.answer)
  }

  for (const phrase of ['谢谢', '谢谢你', '谢啦', '感谢你', 'thank you']) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'identity')
    assert.match(result.answer, /不客气/)
    assertCleanReply(assert, result.answer)
  }

  for (const phrase of ['退下', '退下吧', '你先退下', '你可以走了', '先这样吧', '再见', '拜拜']) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'identity')
    assert.equal(result.data?.action, 'hide', `dismiss should signal hide: ${phrase}`)
    assert.match(result.answer, /退到一边/)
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
  const phrases = ['你好', '你是谁', '你能做什么', '谢谢', '退下', '晚安']
  for (const phrase of phrases) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true)
    assertCleanReply(assert, result.answer)
  }
})
