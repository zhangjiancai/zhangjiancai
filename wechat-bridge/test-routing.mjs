/**
 * routing.mjs 的自检：不需要网络、不需要微信、不需要 dsh。
 *   node test-routing.mjs
 */
import assert from 'node:assert/strict'
import { parseAddressedWorkspace } from './routing.mjs'

const workspaces = [
  { title: 'wechat-todo', path: 'D:\\work\\wechat-todo' },
  { title: 'deepseek-harness', path: 'C:\\work\\deepseek-harness' },
  { title: 'FFT', path: 'D:\\work\\FFT' },
  { title: 'deepseek', path: 'D:\\work\\deepseek' },
]
const current = 'D:\\work\\wechat-todo'

function check(text, expected) {
  const got = parseAddressedWorkspace(text, workspaces, current)
  if (expected === null) {
    assert.equal(got, null, '应当不识别：' + text + '，实际：' + JSON.stringify(got))
  } else {
    assert.ok(got, '应当识别：' + text)
    assert.equal(got.workspace, expected.workspace, text + ' 的工作区')
    assert.equal(got.text, expected.text, text + ' 的任务正文')
    if (expected.unknown) assert.equal(got.unknown, true, text + ' 应标记 unknown')
  }
  console.log('PASS  ' + text)
}

check('在WeChat-ToDo工作区帮我修登录页', {
  workspace: 'D:\\work\\wechat-todo',
  text: '帮我修登录页',
})
check('在 deepseek-harness 工作区，跑一下构建', {
  workspace: 'C:\\work\\deepseek-harness',
  text: '跑一下构建',
})
check('在 FFT 工作区里看看频谱', {
  workspace: 'D:\\work\\FFT',
  text: '看看频谱',
})
check('@wechat-todo 看一下首页', {
  workspace: 'D:\\work\\wechat-todo',
  text: '看一下首页',
})
check('@WECHAT-TODO 看一下首页', {
  workspace: 'D:\\work\\wechat-todo',
  text: '看一下首页',
})
// 精确匹配，不能被 deepseek-harness 抢走
check('在 deepseek 工作区干活', {
  workspace: 'D:\\work\\deepseek',
  text: '干活',
})
// 写错名字：像工作区名的 token 要明确报错，不能悄悄交给当前工作区
check('在 no-such-workspace 工作区干活', {
  workspace: '',
  text: '干活',
  unknown: true,
})
// 普通中文句子不能被误判
check('在工作中，工作区的事情晚点再说', null)
check('在 工作区 干活', null)
check('帮我看看构建', null)
check('@所有人 开会了', null)

// 路径形式：.. 相对当前工作区，解析到一个真实存在的目录
const parent = parseAddressedWorkspace('在 .. 工作区 列目录', workspaces, process.cwd())
assert.ok(parent && parent.workspace, '路径形式应当解析成功')
assert.equal(parent.text, '列目录')
console.log('PASS  在 .. 工作区 列目录 -> ' + parent.workspace)

console.log('\n全部通过')
