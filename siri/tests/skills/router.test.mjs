import { test } from 'node:test'
import assert from 'node:assert/strict'
import { routerModule, captureLogger, sleep } from './_helpers.mjs'

const { IntentRouter, DEFAULT_TIMEOUT_MS, FALLBACK_ANSWER } = routerModule

function makeSkill(overrides = {}) {
  return {
    id: 'test',
    name: '测试技能',
    priority: 50,
    match: () => ({ matched: true }),
    execute: async () => ({ answer: '好的。' }),
    ...overrides,
  }
}

function setup(skills, options = {}) {
  const errors = []
  const results = []
  const logger = options.logger || captureLogger()
  const router = new IntentRouter({
    registry: { list: () => skills },
    timeoutMs: options.timeoutMs === undefined ? 8000 : options.timeoutMs,
    logger,
    onError: options.onError || ((info) => errors.push(info)),
    onResult: options.onResult || ((result) => results.push(result)),
  })
  return { router, errors, results, logger }
}

test('router executes the first matching skill and returns the contract shape', async () => {
  const seen = []
  let captured = null
  const high = makeSkill({
    id: 'high',
    priority: 10,
    execute: async (ctx) => {
      seen.push('high-exec')
      captured = ctx
      return { answer: '  高层技能的回答。  ', speak: ' 要朗读的文本。 ', data: { x: 1 } }
    },
  })
  const low = makeSkill({
    id: 'low',
    priority: 5,
    match: () => { seen.push('low-match'); return { from: 'low' } },
    execute: async () => { seen.push('low-exec'); return { answer: 'low' } },
  })
  const { router, errors, results, logger } = setup([high, low])

  const result = await router.handle('ping', { user: 'zjc', n: 1 })
  assert.deepEqual(Object.keys(result).sort(), ['answer', 'data', 'handled', 'ms', 'skillId', 'speak'])
  assert.equal(result.handled, true)
  assert.equal(result.answer, '高层技能的回答。')
  assert.equal(result.speak, '要朗读的文本。')
  assert.equal(result.skillId, 'high')
  assert.deepEqual(result.data, { x: 1 })
  assert.equal(typeof result.ms, 'number')
  assert.ok(Number.isInteger(result.ms) && result.ms >= 0)

  assert.deepEqual(seen, ['low-match', 'high-exec'])
  assert.equal(captured.text, 'ping')
  assert.deepEqual(captured.match, { matched: true })
  assert.deepEqual(captured.skill, { id: 'high', name: '测试技能', priority: 10 })
  assert.equal(captured.timeoutMs, 8000)
  assert.equal(captured.user, 'zjc')
  assert.equal(captured.n, 1)
  assert.deepEqual(errors, [])
  assert.deepEqual(results, [result])
  assert.ok(logger.entries.some(entry => entry.level === 'info' && entry.text.includes('handled by high')))
})

test('router skips non-matching skills; no match returns { handled: false, ms }', async () => {
  let matchCalls = 0
  let executeCalls = 0
  const skill = makeSkill({
    match: () => { matchCalls += 1; return null },
    execute: async () => { executeCalls += 1; return { answer: 'never' } },
  })
  const { router, errors, results } = setup([skill])

  const result = await router.handle('今天杭州天气怎么样')
  assert.deepEqual(Object.keys(result).sort(), ['handled', 'ms'])
  assert.equal(result.handled, false)
  assert.equal(typeof result.ms, 'number')
  assert.equal(matchCalls, 1)
  assert.equal(executeCalls, 0)
  assert.deepEqual(errors, [])
  assert.deepEqual(results, [result])

  const empty = await router.handle('   ')
  assert.equal(empty.handled, false)
  assert.equal(matchCalls, 1, 'empty text must not probe skills')
})

test('a throwing match() is isolated and later skills still run', async () => {
  const bad = makeSkill({
    id: 'bad-match',
    match: () => { const error = new Error('match exploded at C:\\secret'); error.code = 'E_MATCH'; throw error },
  })
  const good = makeSkill({ id: 'good', execute: async () => ({ answer: '没问题。' }) })
  const { router, errors, logger } = setup([bad, good])

  const result = await router.handle('ping')
  assert.equal(result.handled, true)
  assert.equal(result.skillId, 'good')
  assert.equal(result.answer, '没问题。')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].phase, 'match')
  assert.equal(errors[0].skillId, 'bad-match')
  assert.equal(errors[0].code, 'E_MATCH')
  assert.match(errors[0].message, /match exploded/)
  assert.equal(typeof errors[0].ms, 'number')
  assert.ok(logger.entries.some(entry => entry.level === 'warn' && entry.text.includes('match failed for bad-match')))

  // A match error with no other matching skill falls back to DSH, not an apology.
  const onlyBad = setup([bad])
  const fallback = await onlyBad.router.handle('ping')
  assert.equal(fallback.handled, false)
  assert.equal(onlyBad.errors.length, 1)
})

test('execute errors are isolated: the next matching skill is tried, or a spoken apology is returned', async () => {
  const thrower = makeSkill({
    id: 'thrower',
    execute: async () => { const error = new Error('boom at C:\\secret\\path'); error.code = 'E_BOOM'; throw error },
  })
  const second = makeSkill({ id: 'second', execute: async () => ({ answer: '第二个顶上了。' }) })

  const chained = setup([thrower, second])
  const handled = await chained.router.handle('ping')
  assert.equal(handled.skillId, 'second')
  assert.equal(handled.answer, '第二个顶上了。')
  assert.equal(chained.errors.length, 1)
  assert.equal(chained.errors[0].phase, 'execute')
  assert.equal(chained.errors[0].skillId, 'thrower')
  assert.equal(chained.errors[0].code, 'E_BOOM')

  const alone = setup([thrower])
  const failed = await alone.router.handle('ping')
  assert.equal(failed.handled, true)
  assert.equal(failed.answer, FALLBACK_ANSWER)
  assert.equal(failed.skillId, 'thrower')
  assert.deepEqual(failed.data, { error: true, code: 'SKILL_FAILED' })
  assert.equal(JSON.stringify(failed).includes('secret'), false)
  assert.equal(JSON.stringify(failed).includes('boom'), false)
  assert.equal(alone.errors.length, 1)
  assert.ok(alone.logger.entries.some(entry => entry.level === 'warn' && entry.text.includes('execute failed for thrower')))
})

test('router enforces timeouts and observes late rejections from abandoned executions', async () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 8000)
  assert.equal(setup([]).router.timeoutMs, 8000)

  const slow = makeSkill({ id: 'slow', timeoutMs: 25, execute: () => new Promise(() => {}) })
  const { router, errors } = setup([slow], { timeoutMs: 5000 })
  const started = Date.now()
  const timedOut = await router.handle('慢动作')
  const elapsed = Date.now() - started
  assert.ok(elapsed >= 15 && elapsed < 1000, `timeout took ${elapsed}ms`)
  assert.equal(timedOut.handled, true)
  assert.equal(timedOut.answer, FALLBACK_ANSWER)
  assert.equal(timedOut.skillId, 'slow')
  assert.equal(timedOut.data.code, 'SKILL_FAILED')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].phase, 'timeout')
  assert.equal(errors[0].code, 'SKILL_TIMEOUT')
  assert.match(errors[0].message, /timed out after 25ms/)

  // Router-level timeout applies when the skill has none.
  const routerLevel = setup([makeSkill({ id: 'hang', execute: () => new Promise(() => {}) })], { timeoutMs: 25 })
  const started2 = Date.now()
  const timedOut2 = await routerLevel.router.handle('ping')
  assert.ok(Date.now() - started2 < 1000)
  assert.equal(timedOut2.handled, true)
  assert.equal(routerLevel.errors[0].phase, 'timeout')

  // A late rejection after the timeout must not become an unhandledRejection.
  let unhandled = 0
  const onUnhandled = () => { unhandled += 1 }
  process.on('unhandledRejection', onUnhandled)
  try {
    const late = makeSkill({
      id: 'late',
      timeoutMs: 20,
      execute: () => new Promise((resolve, reject) => setTimeout(() => reject(new Error('late rejection SECRET')), 70)),
    })
    const lateRouter = setup([late])
    const result = await lateRouter.router.handle('late')
    assert.equal(result.handled, true)
    assert.equal(result.skillId, 'late')
    await sleep(140)
    assert.equal(unhandled, 0, 'late rejection must be handled')
    assert.equal(lateRouter.errors.length, 1)
    assert.equal(lateRouter.errors[0].code, 'SKILL_TIMEOUT')
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('skills can abstain with { handled: false }; invalid results are rejected and isolated', async () => {
  const abstain = makeSkill({ id: 'abstain', execute: async () => ({ handled: false }) })
  const next = makeSkill({ id: 'next', execute: async () => ({ answer: '下一个来。' }) })
  const chained = setup([abstain, next])
  const result = await chained.router.handle('ping')
  assert.equal(result.skillId, 'next')
  assert.equal(chained.errors.length, 0)

  const allAbstain = setup([abstain])
  const none = await allAbstain.router.handle('ping')
  assert.equal(none.handled, false)
  assert.deepEqual(Object.keys(none).sort(), ['handled', 'ms'])
  assert.equal(allAbstain.errors.length, 0)

  const invalidValues = [
    undefined,
    null,
    'bare string',
    [],
    { answer: '' },
    { answer: 5 },
    { handled: 'yes', answer: 'x' },
    { answer: 'x', speak: 42 },
    { answer: 'x', speak: '   ' },
  ]
  for (const value of invalidValues) {
    const invalid = makeSkill({ id: 'invalid', execute: async () => value })
    const one = setup([invalid])
    const out = await one.router.handle('ping')
    assert.equal(out.handled, true, JSON.stringify(value))
    assert.equal(out.answer, FALLBACK_ANSWER, JSON.stringify(value))
    assert.equal(out.skillId, 'invalid')
    assert.equal(one.errors.length, 1, JSON.stringify(value))
    assert.equal(one.errors[0].phase, 'result')
    assert.equal(one.errors[0].code, 'SKILL_INVALID_RESULT')
  }
})

test('skills can explicitly defer to DSH with { handled:false, fallbackToDsh:true, reason }', async () => {
  const deferSkill = makeSkill({
    id: 'defer',
    execute: async () => ({ handled: false, fallbackToDsh: true, reason: 'needs-tools', data: { source: 'local' } }),
  })

  const only = setup([deferSkill])
  const result = await only.router.handle('打开某个未知程序')
  assert.deepEqual(Object.keys(result).sort(), ['data', 'fallbackToDsh', 'handled', 'ms', 'reason', 'skillId'])
  assert.equal(result.handled, false)
  assert.equal(result.fallbackToDsh, true)
  assert.equal(result.skillId, 'defer')
  assert.equal(result.reason, 'needs-tools')
  assert.deepEqual(result.data, { source: 'local' })
  assert.equal(result.answer, undefined)
  assert.equal(typeof result.ms, 'number')
  assert.equal(only.errors.length, 0)
  assert.deepEqual(only.results, [result])
  assert.ok(only.logger.entries.some(entry => entry.level === 'info' && entry.text.includes('deferred to DSH by defer')))

  // An explicit deferral ends the local chain: lower-priority skills are NOT
  // consulted (web open failure must not let app.skill retry as an app).
  let lowerCalls = 0
  const next = makeSkill({ id: 'next', execute: async () => { lowerCalls += 1; return { answer: '本地答了。' } } })
  const chained = setup([deferSkill, next])
  const deferred = await chained.router.handle('x')
  assert.equal(deferred.handled, false)
  assert.equal(deferred.fallbackToDsh, true)
  assert.equal(deferred.skillId, 'defer')
  assert.equal(lowerCalls, 0, 'lower-priority skills must not run after explicit deferral')

  // Plain abstain + explicit defer -> the deferral is kept.
  const abstain = makeSkill({ id: 'abstain', execute: async () => ({ handled: false }) })
  const mixed = await setup([abstain, deferSkill]).router.handle('x')
  assert.equal(mixed.handled, false)
  assert.equal(mixed.fallbackToDsh, true)
  assert.equal(mixed.skillId, 'defer')

  // A failing higher-priority skill is isolated, then a lower-priority explicit
  // deferral still reaches DSH as a deferral (not as the router apology).
  const thrower = makeSkill({ id: 'boom', execute: async () => { throw new Error('exploded') } })
  const withFailure = setup([thrower, deferSkill])
  const out = await withFailure.router.handle('x')
  assert.equal(out.handled, false)
  assert.equal(out.fallbackToDsh, true)
  assert.equal(out.skillId, 'defer')
  assert.equal(withFailure.errors.length, 1)
  assert.equal(withFailure.errors[0].skillId, 'boom')

  // handled:true + fallbackToDsh:true is not used by built-in skills; if a user
  // skill returns it, the local answer wins and the flag is not echoed.
  const combined = makeSkill({ id: 'combined', execute: async () => ({ handled: true, fallbackToDsh: true, answer: '本地直接回答。' }) })
  const combinedResult = await setup([combined]).router.handle('x')
  assert.equal(combinedResult.handled, true)
  assert.equal(combinedResult.answer, '本地直接回答。')
  assert.equal(combinedResult.fallbackToDsh, undefined)

  // A deferral without reason still carries fallbackToDsh, with no reason key.
  const silentDefer = makeSkill({ id: 'silent-defer', execute: async () => ({ handled: false, fallbackToDsh: true }) })
  const silent = await setup([silentDefer]).router.handle('x')
  assert.equal(silent.fallbackToDsh, true)
  assert.equal('reason' in silent, false)

  // Non-boolean fallbackToDsh is an invalid result -> isolated as usual.
  const badType = makeSkill({ id: 'bad-type', execute: async () => ({ handled: false, fallbackToDsh: 'yes' }) })
  const bad = await setup([badType]).router.handle('x')
  assert.equal(bad.handled, true)
  assert.equal(bad.answer, FALLBACK_ANSWER)
  assert.equal(bad.data.error, true)
  assert.equal(bad.fallbackToDsh, undefined)
})

test('callbacks and logging failures never break routing', async () => {
  const results = []
  let errorCalls = 0
  const { router, logger } = setup([makeSkill({ id: 'ok' })], {
    onResult: (result) => { results.push(result); throw new Error('onResult callback boom') },
    onError: () => { errorCalls += 1 },
  })
  const result = await router.handle('ping')
  assert.equal(result.handled, true)
  assert.equal(results.length, 1)
  assert.ok(logger.entries.some(entry => entry.level === 'warn' && entry.text.includes('onResult callback failed')))

  const throwingError = setup([makeSkill({ id: 'bad', execute: async () => { throw new Error('nope') } })], {
    onError: () => { errorCalls += 1; throw new Error('onError callback boom') },
  })
  const out = await throwingError.router.handle('ping')
  assert.equal(out.handled, true)
  assert.equal(out.skillId, 'bad')
  assert.equal(errorCalls, 1)
  assert.ok(throwingError.logger.entries.some(entry => entry.level === 'warn' && entry.text.includes('onError callback failed')))

  // No matching skill still reports the unhandled outcome through onResult.
  const noMatch = setup([makeSkill({ id: 'never', match: () => null })])
  const fallback = await noMatch.router.handle('nothing')
  assert.equal(fallback.handled, false)
  assert.equal(noMatch.results.length, 1)
  assert.equal(noMatch.results[0], fallback)
})

test('router constructor validates its registry', () => {
  assert.throws(() => new IntentRouter(), /SkillRegistry/)
  assert.throws(() => new IntentRouter({ registry: {} }), /SkillRegistry/)
  // Invalid timeout values fall back to the 8s default.
  const router = new IntentRouter({ registry: { list: () => [] }, timeoutMs: -5 })
  assert.equal(router.timeoutMs, 8000)
})
