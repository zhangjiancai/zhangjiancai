import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { registryModule, BUILTIN_SKILLS_DIR, tempDir, writeSkill, captureLogger } from './_helpers.mjs'

const { SkillRegistry } = registryModule

function skillSource(id, priority, options = {}) {
  const name = options.name || `测试技能 ${id}`
  const trigger = options.trigger || `触发:${id}`
  const answer = options.answer || `回复:${id}`
  const timeout = options.timeoutMs === undefined ? '' : `, timeoutMs: ${options.timeoutMs}`
  return [
    "'use strict'",
    `module.exports = {`,
    `  id: ${JSON.stringify(id)},`,
    `  name: ${JSON.stringify(name)},`,
    `  priority: ${priority},`,
    `  match: (text) => text === ${JSON.stringify(trigger)},`,
    `  execute: async () => ({ answer: ${JSON.stringify(answer)} })${timeout},`,
    `}`,
    '',
  ].join('\n')
}

test('SkillRegistry loads the built-in skills in priority order', (t) => {
  const logger = captureLogger()
  const userDir = path.join(tempDir(t), 'does-not-exist-yet')
  const registry = new SkillRegistry({ builtinDir: BUILTIN_SKILLS_DIR, userSkillsDir: userDir, logger })

  assert.deepEqual(registry.list().map(skill => skill.id), ['system', 'identity', 'time', 'web', 'app'])
  assert.deepEqual(registry.list().map(skill => skill.priority), [100, 90, 85, 80, 60])
  assert.equal(registry.size, 5)
  assert.equal(registry.get('app').id, 'app')
  assert.equal(registry.get('nope'), null)
  for (const skill of registry.list()) {
    assert.equal(typeof skill.id, 'string')
    assert.equal(typeof skill.name, 'string')
    assert.equal(typeof skill.priority, 'number')
    assert.equal(typeof skill.match, 'function')
    assert.equal(typeof skill.execute, 'function')
  }

  const stats = registry.stats()
  assert.equal(stats.loaded, 5)
  assert.equal(stats.builtin, 5)
  assert.equal(stats.user, 0)
  assert.deepEqual(stats.errors, [])

  // list() returns a copy; mutating it must not affect the registry.
  const copy = registry.list()
  copy.pop()
  assert.equal(registry.size, 5)
})

test('user skills are loaded after built-ins and reload() picks up edits and removals', async (t) => {
  const dir = tempDir(t)
  const logger = captureLogger()
  const registry = new SkillRegistry({ builtinDir: BUILTIN_SKILLS_DIR, userSkillsDir: dir, logger })

  writeSkill(dir, 'hello.skill.cjs', skillSource('hello', 75, { trigger: '测试你好', answer: '测试回复' }))
  let stats = registry.reload()
  assert.deepEqual(registry.list().map(skill => skill.id), ['system', 'identity', 'time', 'web', 'hello', 'app'])
  assert.equal(stats.loaded, 6)
  assert.equal(stats.user, 1)
  assert.deepEqual(stats.errors, [])
  assert.deepEqual(stats, registry.stats())
  assert.equal(registry.get('hello').priority, 75)

  // Edit the same file: reload must bypass the require cache and see the change.
  writeSkill(dir, 'hello.skill.cjs', skillSource('hello', 1, { trigger: '测试你好', answer: '更新后的回复' }))
  stats = registry.reload()
  assert.deepEqual(registry.list().map(skill => skill.id), ['system', 'identity', 'time', 'web', 'app', 'hello'])
  assert.equal(stats.loaded, 6)
  const updated = await registry.get('hello').execute({})
  assert.equal(updated.answer, '更新后的回复')

  fs.rmSync(path.join(dir, 'hello.skill.cjs'))
  stats = registry.reload()
  assert.equal(registry.get('hello'), null)
  assert.equal(stats.loaded, 5)
  assert.equal(stats.user, 0)
  assert.deepEqual(stats.errors, [])
  assert.deepEqual(registry.list().map(skill => skill.id), ['system', 'identity', 'time', 'web', 'app'])
})

test('bad, throwing, invalid and duplicate user skills are skipped without breaking the registry', async (t) => {
  const dir = tempDir(t)
  const logger = captureLogger()

  writeSkill(dir, 'syntax.skill.cjs', 'module.exports = {')
  writeSkill(dir, 'throws.skill.cjs', "throw new Error('kaboom at load at C:\\\\secret')")
  writeSkill(dir, 'nomatch.skill.cjs', "module.exports = { id: 'nomatch', name: '无匹配', priority: 1, execute: async () => ({ answer: 'x' }) }")
  writeSkill(dir, 'badexec.skill.cjs', "module.exports = { id: 'badexec', name: '坏执行', priority: 1, match: () => ({}), execute: 42 }")
  writeSkill(dir, 'badpriority.skill.cjs', "module.exports = { id: 'badpriority', name: '坏优先级', priority: 'high', match: () => ({}), execute: async () => ({ answer: 'x' }) }")
  writeSkill(dir, 'badid.skill.cjs', "module.exports = { id: 'Bad Id', name: '坏标识', priority: 1, match: () => ({}), execute: async () => ({ answer: 'x' }) }")
  writeSkill(dir, 'notobject.skill.cjs', 'module.exports = 42')
  writeSkill(dir, 'badtimeout.skill.cjs', "module.exports = { id: 'badtimeout', name: '坏超时', priority: 1, timeoutMs: -5, match: () => ({}), execute: async () => ({ answer: 'x' }) }")
  writeSkill(dir, 'duplicate.skill.cjs', "module.exports = { id: 'app', name: '劫持技能', priority: 999, match: () => ({ hijacked: true }), execute: async () => ({ answer: 'HIJACKED' }) }")
  writeSkill(dir, 'good.skill.cjs', skillSource('good', 70))
  writeSkill(dir, 'helper.cjs', "module.exports = { id: 'helper', name: 'not a skill', priority: 999, match: () => ({}), execute: async () => ({ answer: 'x' }) }")
  writeSkill(dir, 'notes.txt', 'just some notes')

  let registry
  assert.doesNotThrow(() => {
    registry = new SkillRegistry({ builtinDir: BUILTIN_SKILLS_DIR, userSkillsDir: dir, logger })
  })
  const ids = registry.list().map(skill => skill.id)
  assert.deepEqual(ids, ['system', 'identity', 'time', 'web', 'good', 'app'])
  assert.equal(registry.size, 6)
  assert.equal(registry.get('good').priority, 70)
  assert.equal(registry.get('helper'), null)
  assert.equal(registry.get('duplicate'), null)

  // A user skill can never shadow a built-in id.
  assert.equal(registry.get('app').name, '应用启动与关闭')
  const appSkill = registry.get('app')
  assert.equal(await appSkill.execute({ match: { action: 'open', target: '' }, launcher: {} }).then(result => result.answer), '你想打开哪个应用？')

  const stats = registry.stats()
  assert.equal(stats.loaded, 6)
  assert.equal(stats.builtin, 5)
  assert.equal(stats.user, 1)
  assert.equal(stats.errors.length, 9, JSON.stringify(stats.errors, null, 2))
  const messages = stats.errors.map(error => error.message).join('\n')
  assert.match(messages, /failed to load/)
  assert.match(messages, /match must be a function/)
  assert.match(messages, /execute must be a function/)
  assert.match(messages, /priority must be a finite number/)
  assert.match(messages, /id must be a lowercase string/)
  assert.match(messages, /module\.exports must be a plain object/)
  assert.match(messages, /timeoutMs must be a number/)
  assert.match(messages, /duplicate skill id "app"/)
  for (const error of stats.errors) {
    assert.equal(typeof error.file, 'string')
    assert.ok(error.file.endsWith('.skill.cjs'), error.file)
    assert.equal(error.source, 'user')
  }
  const warnings = logger.entries.filter(entry => entry.level === 'warn')
  assert.equal(warnings.length, 9)
  assert.ok(warnings.some(entry => entry.text.includes('skipped user skill duplicate.skill.cjs')))
  assert.ok(logger.entries.some(entry => entry.level === 'info' && entry.text.includes('loaded 6 skill(s)')))

  // stats()/errors are snapshots.
  const errored = registry.stats()
  errored.errors.length = 0
  assert.equal(registry.stats().errors.length, 9)

  // Fix the syntax-error file: reload recovers it and drops one error.
  writeSkill(dir, 'syntax.skill.cjs', skillSource('fixed', 65))
  const after = registry.reload()
  assert.equal(after.loaded, 7)
  assert.equal(after.errors.length, 8)
  assert.deepEqual(registry.list().map(skill => skill.id), ['system', 'identity', 'time', 'web', 'good', 'fixed', 'app'])
})

test('builtin ordering ties break by id; missing directories are tolerated', (t) => {
  const dir = tempDir(t)
  writeSkill(dir, 'b.skill.cjs', skillSource('zeta', 42))
  writeSkill(dir, 'a.skill.cjs', skillSource('alpha', 42))
  const registry = new SkillRegistry({ builtinDir: BUILTIN_SKILLS_DIR, userSkillsDir: dir })
  const ids = registry.list().map(skill => skill.id)
  assert.deepEqual(ids, ['system', 'identity', 'time', 'web', 'app', 'alpha', 'zeta'])

  const missingUser = new SkillRegistry({ builtinDir: BUILTIN_SKILLS_DIR, userSkillsDir: path.join(dir, 'no-such-dir') })
  assert.equal(missingUser.stats().loaded, 5)
  assert.deepEqual(missingUser.stats().errors, [])

  const missingBuiltin = new SkillRegistry({ builtinDir: path.join(dir, 'no-builtin'), userSkillsDir: dir })
  assert.equal(missingBuiltin.stats().loaded, 2)
  assert.equal(missingBuiltin.stats().errors.length, 1)
  assert.match(missingBuiltin.stats().errors[0].message, /cannot read skills directory/)

  assert.throws(() => new SkillRegistry({}), /builtinDir/)
  assert.throws(() => new SkillRegistry(), /builtinDir/)
})
