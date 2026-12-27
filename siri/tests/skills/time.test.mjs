import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAutomation, makeAutomation, tempDir, FIXED_NOW, callNames, assertCleanReply, assertCleanData, captureLogger } from './_helpers.mjs'

test('time.skill answers clock, date and weekday in Asia/Shanghai', async (t) => {
  const { automation } = makeAutomation(t)

  const clock = await automation.handle('现在几点')
  assert.equal(clock.handled, true)
  assert.equal(clock.skillId, 'time')
  assert.equal(clock.answer, '下午好，现在是 16 点 51 分。')
  assert.equal(clock.data.timezone, 'Asia/Shanghai')
  assert.equal(clock.data.hour, 16)
  assert.equal(clock.data.minute, 51)
  assertCleanReply(assert, clock.answer)
  assertCleanData(assert, clock.data)

  for (const phrase of ['几点了', '现在几点了', '现在是什么时间', '什么时间了', '看一下时间', '报时', '现在时间', '你知道现在几点吗']) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'time', phrase)
    assert.equal(result.answer, '下午好，现在是 16 点 51 分。', phrase)
    assertCleanReply(assert, result.answer)
  }

  const date = await automation.handle('今天几号')
  assert.equal(date.skillId, 'time')
  assert.equal(date.answer, '今天是 12 月 27 日，星期日。')
  for (const phrase of ['今天几月几号', '今天是多少号', '今天什么日期', '今天是什么日期', '几号了', '今天日期', '今天是几号呀', '今天几号星期几']) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'time', phrase)
    assert.equal(result.answer, '今天是 12 月 27 日，星期日。', phrase)
    assertCleanReply(assert, result.answer)
  }

  const weekday = await automation.handle('今天星期几')
  assert.equal(weekday.skillId, 'time')
  assert.equal(weekday.answer, '今天是星期日。')
  for (const phrase of ['周几', '今天周几', '星期几', '今天礼拜几', '今天星期几呀']) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'time', phrase)
    assert.equal(result.answer, '今天是星期日。', phrase)
    assertCleanReply(assert, result.answer)
  }
})

test('time.skill respects Shanghai midnight boundaries and minute-zero phrasing', async (t) => {
  const { automation } = makeAutomation(t, { now: () => new Date('2026-12-27T16:30:00Z') })
  const clock = await automation.handle('现在几点')
  assert.equal(clock.answer, '夜深了，现在是 0 点 30 分。')
  assert.equal(clock.data.hour, 0)
  assert.equal(clock.data.minute, 30)
  const date = await automation.handle('今天几号')
  assert.equal(date.answer, '今天是 12 月 28 日，星期一。')
  const weekday = await automation.handle('今天星期几')
  assert.equal(weekday.answer, '今天是星期一。')

  const evening = createAutomation({
    config: { maxSkillMs: 8000 },
    launcher: { async openApp() {}, async openUri() {}, async closeApp() {}, async listApps() { return [] } },
    system: { async lock() {} },
    userSkillsDir: tempDir(t),
    now: () => new Date('2026-12-27T12:00:00Z'), // 20:00 in Shanghai
    logger: captureLogger(),
  })
  const exact = await evening.handle('现在几点')
  assert.equal(exact.answer, '晚上好，现在是 20 点整。')

  // Boundaries: 05:00 -> 早上好, 11:00 -> 中午好, 14:00 -> 下午好, 18:00 -> 晚上好
  const cases = [
    ['2026-12-27T21:00:00Z', '05', '早上好，现在是 5 点整。'],
    ['2026-12-28T03:00:00Z', '11', '中午好，现在是 11 点整。'],
    ['2026-12-28T06:00:00Z', '14', '下午好，现在是 14 点整。'],
    ['2026-12-28T10:00:00Z', '18', '晚上好，现在是 18 点整。'],
  ]
  for (const [iso, hour, expected] of cases) {
    const automation = createAutomation({
      config: { maxSkillMs: 8000 },
      launcher: { async openApp() {}, async openUri() {}, async closeApp() {}, async listApps() { return [] } },
      system: { async lock() {} },
      userSkillsDir: tempDir(t),
      now: () => new Date(iso),
      logger: captureLogger(),
    })
    const result = await automation.handle('现在几点')
    assert.equal(result.data.hour, Number(hour), iso)
    assert.equal(result.answer, expected, iso)
  }
})

test('time.skill accepts ctx.now overrides and ignores non-time questions', async (t) => {
  const { automation, launcher, system } = makeAutomation(t)

  const overridden = await automation.handle('现在几点', { now: new Date('2026-01-01T00:05:00Z') })
  assert.equal(overridden.handled, true)
  assert.equal(overridden.answer, '早上好，现在是 8 点 5 分。')
  assert.equal(overridden.data.year, 2026)
  assert.equal(overridden.data.month, 1)
  assert.equal(overridden.data.day, 1)

  const overriddenFn = await automation.handle('今天几号', { now: () => new Date('2026-02-28T16:10:00Z') })
  assert.equal(overriddenFn.answer, '今天是 3 月 1 日，星期日。')

  for (const phrase of ['明天几点日落', '现在几点睡觉好', '今天天气怎么样', '时间是什么', '你知道时间吗']) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, false, phrase)
  }
  assert.deepEqual(callNames(launcher), [])
  assert.deepEqual(system.calls, [])
})

test('time.skill falls back gracefully for an invalid injected clock', async (t) => {
  const { automation } = makeAutomation(t, { now: () => new Date('not a date') })
  const result = await automation.handle('现在几点')
  assert.equal(result.handled, true)
  assert.equal(result.skillId, 'time')
  assert.ok(Number.isFinite(result.data.hour))
  assertCleanReply(assert, result.answer)
})
