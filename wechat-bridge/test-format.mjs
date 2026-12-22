/** `node test-format.mjs` —— format.mjs 的自测，不联网、不依赖桥接。 */
import assert from 'node:assert/strict'
import { splitSegments, toPlainText } from './format.mjs'

let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log('PASS ' + name)
}

check('行内记号全去掉', () => {
  assert.equal(
    toPlainText('**粗体**、`代码`、[链接](https://example.com) 和 ~~删除~~'),
    '粗体、代码、链接（https://example.com） 和 删除',
  )
})

check('标题 / 列表 / 引用', () => {
  assert.equal(toPlainText('### 标题\n- 甲\n- 乙\n> 引用'), '标题\n· 甲\n· 乙\n引用')
})

check('表格去掉分隔行', () => {
  assert.equal(toPlainText('| 项目 | 值 |\n|---|---|\n| A | 1 |'), '项目 · 值\nA · 1')
})

check('分隔线整行丢弃', () => {
  assert.equal(toPlainText('上\n---\n下'), '上\n下')
})

check('标识符里的下划线不动', () => {
  assert.equal(toPlainText('WECHAT_ALLOW 和 bridge.mjs 不要动'), 'WECHAT_ALLOW 和 bridge.mjs 不要动')
})

check('正文 + 代码 + 正文 拆成三段', () => {
  const segs = splitSegments('前言\n```js\nconst a = 1\nconsole.log(a)\n```\n后记')
  assert.deepEqual(segs.map(s => s.kind), ['text', 'code', 'text'])
  assert.equal(segs[1].lang, 'js')
  assert.equal(segs[1].text, 'const a = 1\nconsole.log(a)')
  assert.equal(segs[0].text, '前言')
  assert.equal(segs[2].text, '后记')
})

check('代码里的 Markdown 记号保持不变', () => {
  const segs = splitSegments('```\n**不是粗体**\n```')
  assert.equal(segs.length, 1)
  assert.equal(segs[0].kind, 'code')
  assert.equal(segs[0].text, '**不是粗体**')
})

check('围栏没闭合时后面全算代码', () => {
  const segs = splitSegments('说明\n```\nfoo **bar**\n')
  assert.deepEqual(segs.map(s => s.kind), ['text', 'code'])
  assert.equal(segs[1].text, 'foo **bar**')
})

check('多个代码块', () => {
  const segs = splitSegments('A\n```\n1\n```\nB\n```\n2\n```')
  assert.deepEqual(segs.map(s => s.kind), ['text', 'code', 'text', 'code'])
})

check('空内容', () => {
  assert.deepEqual(splitSegments(''), [])
  assert.equal(toPlainText(''), '')
})

check('纯代码没有正文', () => {
  const segs = splitSegments('```python\nprint(1)\n```')
  assert.deepEqual(segs.map(s => s.kind), ['code'])
})

console.log('\n' + passed + ' 项全部通过')
