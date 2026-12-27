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

test('curated Chinese and Latin homophone/ASR variants all wake with their command intact', () => {
  // Variants named in the field report plus additional common SenseVoice spellings.
  const han = [
    '西里', '西礼', '希里', '希礼', '思睿', '思瑞', '思丽', '丝瑞', '斯瑞', '思莉',
    '西丽', '西莉', '希丽', '希莉', '思蕊', '思芮', '思锐', '斯睿', '斯蕊', '斯芮',
    '斯丽', '斯莉', '丝丽', '丝莉', '西瑞', '希瑞', '熙瑞', '熙睿', '西芮', '希芮',
  ]
  for (const word of han) {
    const result = matchWakeWord(`${word}打开记事本。`)
    assert.ok(result, `expected wake for ${word}`)
    assert.equal(result.command, '打开记事本。', `command for ${word}`)
    assert.equal(result.matched, word, `matched for ${word}`)
  }
  const latin = ['siri', 'SIRI', 'siry', 'sri', 'seri', 'seary', 'syri', 'siree', 'seree', 'sery', 'serry', 'sirri', 'sieri', 'Ciri']
  for (const word of latin) {
    const result = matchWakeWord(`${word}, open notepad.`)
    assert.ok(result, `expected wake for ${word}`)
    assert.equal(result.command, 'open notepad.', `command for ${word}`)
  }
})

test('optional leading fillers, repeated greetings, punctuation and spelled-out S I R I are accepted', () => {
  const cases = [
    ['呃，Siri，打开设置', '打开设置', '呃，Siri'],
    ['额，嗯，希丽，打开记事本。', '打开记事本。', '额，嗯，希丽'],
    ['哎，哎，思瑞！现在几点？', '现在几点？', '哎，哎，思瑞'],
    ['你好，哈喽，Siri 打开设置', '打开设置', '你好，哈喽，Siri'],
    ['……，Siri，打开记事本', '打开记事本', 'Siri'],
    ['hello, Siri, what time is it?', 'what time is it?', 'hello, Siri'],
    ['呃，S I R I，打开设置', '打开设置', '呃，S I R I'],
    ['S.I.R.I. open notepad', 'open notepad', 'S.I.R.I'],
  ]
  for (const [transcript, command, matched] of cases) {
    const result = matchWakeWord(transcript)
    assert.ok(result, `expected wake for: ${transcript}`)
    assert.equal(result.command, command, `command for: ${transcript}`)
    assert.equal(result.matched.toLowerCase(), matched.toLowerCase(), `matched for: ${transcript}`)
  }
})

test('older main-process word/greeting lists are extended for the Siri family', () => {
  const oldWords = ['siri', 'siry', 'sri', 'seri', 'seary', 'syri', '西里', '西礼', '希里', '希礼', '思睿', '思瑞', '希瑞', '西瑞', '思丽', '丝瑞', '斯瑞', '思莉']
  const oldGreetings = ['hey', 'hi', 'ok', 'okay', 'he', 'hay', '嗨', '嘿', '喂', '嗯', '啊', '你好']
  for (const text of ['希丽，打开记事本。', '思蕊打开设置', '呃，思瑞，你好', 'hello, Siri, help', 'S I R I，打开设置', '斯瑞打开记事本']) {
    const result = matchWakeWord(text, { words: oldWords, greetings: oldGreetings })
    assert.ok(result, `old config should still match: ${text}`)
  }
  // An unrelated custom wake word keeps its own narrow greeting list.
  assert.equal(matchWakeWord('嗯，小星，打开设置', { words: ['小星'], greetings: ['嘿'] }), null)
})

test('Latin boundaries, Han compounds and the old self-pickup text never wake', () => {
  for (const text of [
    '日本。打开记事本。',
    '日本。',
    '西里尔字母是什么？',
    '西里西亚在哪里？',
    '斯里兰卡的首都是哪里？',
    'Sirius is the brightest star.',
    'Siren sounds are loud.',
    'Serious question about the weather.',
    'Story time for children.',
    'Syringe on the table.',
    'City lights are beautiful.',
    'I met Ciri in the middle of this sentence.',
    '我想了解一下思瑞的含义。',
    '今天思瑞没有来。',
  ]) {
    assert.equal(matchWakeWord(text), null, `should not match: ${text}`)
  }
  // "Ciri" is accepted only as a leading wake word, not inside a sentence.
  assert.equal(matchWakeWord('Ciri, open settings').command, 'open settings')
})
