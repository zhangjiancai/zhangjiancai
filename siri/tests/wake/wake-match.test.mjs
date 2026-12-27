import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { matchWakeWord, normalizeTranscript } = require('../../src/renderer/services/wake.js')

// These transcripts are the real SenseVoice outputs for the SAPI fixtures in
// tests/wake/fixtures (see probe-transcripts.mjs).
test('matches real SenseVoice wake transcripts and extracts commands', () => {
  const cases = [
    ['Siri.', { command: '', matched: 'Siri' }],
    ['siri,打开记事本。', { command: '打开记事本。', matched: 'siri' }],
    ['siri中国的首都是哪里？', { command: '中国的首都是哪里？', matched: 'siri' }],
    ['he siri,打开记事本。', { command: '打开记事本。', matched: 'he siri' }],
    ['Hi, Siri, what is the capital of China.', { command: 'what is the capital of China.', matched: 'Hi, Siri' }],
    ['西礼打开记事本。', { command: '打开记事本。', matched: '西礼' }],
    ['嗯，Siri！帮我查一下。', { command: '帮我查一下。', matched: '嗯，Siri' }],
  ]
  for (const [transcript, expected] of cases) {
    const result = matchWakeWord(transcript)
    assert.ok(result, `expected a wake match for: ${transcript}`)
    assert.equal(result.command, expected.command, `command for ${transcript}`)
    assert.equal(result.matched.toLowerCase(), expected.matched.toLowerCase(), `matched for ${transcript}`)
  }
})

test('does not wake on ordinary sentences or wake word in the middle', () => {
  for (const text of [
    '今天天气怎么样？',
    '请问 Siri 是什么？',
    '我想了解一下西里尔字母。',
    'serious question about the weather',
    'city lights are beautiful',
    '这杯西礼茶不错',
    '帮我写一封给 Siri 团队的邮件',
    '',
    '。，！',
  ]) {
    assert.equal(matchWakeWord(text), null, `should not match: ${text}`)
  }
})

test('custom wake words and greetings are supported', () => {
  const options = { words: ['小星'], greetings: ['嘿'] }
  assert.equal(matchWakeWord('嘿，小星，打开设置', options).command, '打开设置')
  assert.equal(matchWakeWord('小星', options).command, '')
  assert.equal(matchWakeWord('Siri', options), null)
})

test('normalizes whitespace and strips edge punctuation from commands', () => {
  assert.equal(normalizeTranscript('  Siri\u3000 你好  '), 'Siri 你好')
  assert.equal(matchWakeWord('Siri，“打开设置”').command, '打开设置')
  assert.equal(matchWakeWord('Siri，1+1等于几？').command, '1+1等于几？')
})
