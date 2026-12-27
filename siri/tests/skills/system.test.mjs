import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeAutomation, assertCleanReply, assertCleanData, callNames } from './_helpers.mjs'

test('system.skill locks through the injected ctx.system.lock only', async (t) => {
  const { automation, launcher, system } = makeAutomation(t)
  const phrases = ['锁屏', '锁屏吧', '锁一下屏', '锁定电脑', '锁定屏幕', '锁定计算机', '锁电脑', '把电脑锁上', '把屏幕锁上', '帮我锁屏', '请锁定电脑']
  for (const phrase of phrases) {
    system.reset()
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'system', phrase)
    assert.equal(result.answer, '好的，正在锁屏。', phrase)
    assert.deepEqual(system.calls, [{ method: 'lock' }], phrase)
    assertCleanReply(assert, result.answer)
    assertCleanData(assert, result.data)
  }
  assert.deepEqual(callNames(launcher), [])
})

test('system.skill never handles shutdown / restart / sleep / sign-out or questions', async (t) => {
  const { automation, launcher, system } = makeAutomation(t)
  const dangerous = ['关机', '关电脑', '重启', '重启电脑', '注销', '睡眠', '休眠', '请关机', '帮我重启电脑', '锁屏密码是什么', '怎么锁屏', '关机怎么取消']
  for (const phrase of dangerous) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, false, `must fall back to DSH, never execute: ${phrase} -> ${JSON.stringify(result)}`)
  }
  assert.deepEqual(system.calls, [])
  assert.deepEqual(callNames(launcher), [])
})

test('system.skill gives a friendly hint when lock fails or is unavailable', async (t) => {
  const first = makeAutomation(t, { systemOptions: { lockError: new Error('native failure at C:\\secret\\user32') } })
  const failed = await first.automation.handle('锁屏')
  assert.equal(failed.handled, true)
  assert.equal(failed.skillId, 'system')
  assert.match(failed.answer, /Windows 加 L/)
  assert.match(failed.answer, /没能锁上/)
  assertCleanReply(assert, failed.answer)
  assertCleanData(assert, failed.data)
  assert.equal(failed.data.ok, false)
  assert.equal(JSON.stringify(failed).includes('secret'), false)
  assert.equal(first.system.calls.length, 1)

  const second = makeAutomation(t)
  const unavailable = await second.automation.handle('锁屏', { system: {} })
  assert.equal(unavailable.handled, true)
  assert.match(unavailable.answer, /Windows 加 L/)
  assertCleanReply(assert, unavailable.answer)
  assert.deepEqual(second.system.calls, [])
})
