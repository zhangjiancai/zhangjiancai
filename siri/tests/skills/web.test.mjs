import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeAutomation, assertCleanReply, assertCleanData, callsOf, callNames } from './_helpers.mjs'

test('web.skill opens known site aliases and real domains', async (t) => {
  const { automation, launcher, system } = makeAutomation(t)
  const cases = [
    ['打开百度', 'https://www.baidu.com/', '好的，正在打开百度。'],
    ['打开百度官网', 'https://www.baidu.com/', '好的，正在打开百度。'],
    ['访问淘宝', 'https://www.taobao.com/', '好的，正在打开淘宝。'],
    ['进入京东商城', 'https://www.jd.com/', '好的，正在打开京东。'],
    ['打开B站', 'https://www.bilibili.com/', '好的，正在打开哔哩哔哩。'],
    ['打开 GitHub', 'https://github.com/', '好的，正在打开GitHub。'],
    ['前往知乎', 'https://www.zhihu.com/', '好的，正在打开知乎。'],
    ['打开github.com', 'https://github.com/', '好的，正在打开github.com。'],
    ['打开 example.com', 'https://example.com/', '好的，正在打开example.com。'],
    ['打开 www.baidu.com', 'https://www.baidu.com/', '好的，正在打开baidu.com。'],
    ['打开 https://example.com/a?b=1#top', 'https://example.com/a?b=1#top', '好的，正在打开example.com。'],
    ['打开example.com/path?q=1', 'https://example.com/path?q=1', '好的，正在打开example.com。'],
  ]
  for (const [phrase, url, answer] of cases) {
    launcher.reset()
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'web', phrase)
    assert.equal(result.answer, answer, phrase)
    assert.deepEqual(callsOf(launcher, 'openUri').map(call => call.args[0]), [url], phrase)
    assert.deepEqual(callNames(launcher), ['openUri'], `${phrase} should not touch app discovery`)
    assertCleanReply(assert, result.answer)
    assertCleanData(assert, result.data)
  }
  assert.deepEqual(system.calls, [])
})

test('web.skill only searches on explicit search commands and uses default browser', async (t) => {
  const { automation, launcher } = makeAutomation(t, {
    config: { searchUrlTemplate: 'https://www.bing.com/search?q={query}' },
  })

  launcher.reset()
  const first = await automation.handle('百度一下杭州天气')
  assert.equal(first.skillId, 'web')
  assert.equal(first.answer, '好的，正在帮你搜索「杭州天气」。')
  assert.deepEqual(callsOf(launcher, 'openUri').map(call => call.args[0]), [
    'https://www.bing.com/search?q=%E6%9D%AD%E5%B7%9E%E5%A4%A9%E6%B0%94',
  ])
  assertCleanReply(assert, first.answer)

  for (const phrase of ['搜索一下 杭州 天气', '帮我搜一下杭州 天气', '上网搜一下杭州 天气', '搜索杭州 天气', '百度搜索一下杭州 天气']) {
    launcher.reset()
    const result = await automation.handle(phrase)
    assert.equal(result.handled, true, phrase)
    assert.equal(result.skillId, 'web', phrase)
    assert.equal(callsOf(launcher, 'openUri').length, 1, phrase)
    const url = callsOf(launcher, 'openUri')[0].args[0]
    assert.ok(url.startsWith('https://www.bing.com/search?q='), `${phrase}: ${url}`)
    assert.equal(decodeURIComponent(url.split('q=')[1]), '杭州 天气', phrase)
  }

  launcher.reset()
  const prefixed = await automation.handle('帮我用百度搜一下今天的新闻')
  assert.equal(prefixed.skillId, 'web')
  assert.equal(decodeURIComponent(callsOf(launcher, 'openUri')[0].args[0].split('q=')[1]), '今天的新闻')

  // An explicit search always goes to the configured search engine, even if a
  // site alias has the same name.
  launcher.reset()
  const searchSite = await automation.handle('搜索一下抖音')
  assert.equal(searchSite.skillId, 'web')
  assert.match(callsOf(launcher, 'openUri')[0].args[0], /^https:\/\/www\.bing\.com\/search\?q=/)

  // Empty search asks what to search, and never opens the browser.
  launcher.reset()
  const empty = await automation.handle('搜一下')
  assert.equal(empty.handled, true)
  assert.equal(empty.skillId, 'web')
  assert.equal(empty.answer, '你想搜索什么？')
  assert.deepEqual(launcher.calls, [])

  const empty2 = await automation.handle('帮我搜索一下')
  assert.equal(empty2.answer, '你想搜索什么？')
  assert.deepEqual(launcher.calls, [])
})

test('web.skill uses ctx.config.searchUrlTemplate and falls back to the safe default', async (t) => {
  const custom = makeAutomation(t, { config: { searchUrlTemplate: 'https://search.example/?q={query}&src=siri' } })
  const result = await custom.automation.handle('搜索一下 杭州 天气')
  assert.equal(callsOf(custom.launcher, 'openUri')[0].args[0], 'https://search.example/?q=%E6%9D%AD%E5%B7%9E%20%E5%A4%A9%E6%B0%94&src=siri')

  for (const template of ['javascript:alert({query})', 'file:///C:/x?q={query}', 'https://no-placeholder.example/search', '']) {
    const bad = makeAutomation(t, { config: { searchUrlTemplate: template } })
    const answer = await bad.automation.handle('搜索一下天气')
    assert.equal(answer.handled, true, template)
    const url = callsOf(bad.launcher, 'openUri')[0].args[0]
    assert.ok(url.startsWith('https://www.bing.com/search?q='), `${template} -> ${url}`)
  }
})

test('web.skill leaves knowledge questions and non-web commands to DSH / other skills', async (t) => {
  const { automation, launcher, system } = makeAutomation(t)
  const fallbackPhrases = ['查一下杭州天气', '查一查明天的火车票', '找一下附近的餐厅', '打开网页为什么这么慢']
  for (const phrase of fallbackPhrases) {
    const result = await automation.handle(phrase)
    assert.equal(result.handled, false, `${phrase} -> ${JSON.stringify(result)}`)
    assert.deepEqual(launcher.calls, [], phrase)
  }
  assert.deepEqual(system.calls, [])

  // "查一下现在几点" is a time question, not a web search: it may be answered
  // locally by time.skill, but must never open a browser.
  launcher.reset()
  const timeLike = await automation.handle('查一下现在几点')
  assert.ok(timeLike.handled === false || timeLike.skillId === 'time', JSON.stringify(timeLike))
  assert.equal(callsOf(launcher, 'openUri').length, 0)

  // "打开<未知网站/词>" must not be treated as a web search or URL.
  for (const phrase of ['打开百度贴吧', '打开一个不存在的网站', '打开 javascript:alert(1)', '打开 file:///C:/Windows/win.ini', '打开 ftp://example.com']) {
    launcher.reset()
    const result = await automation.handle(phrase)
    assert.equal(callsOf(launcher, 'openUri').length, 0, `${phrase} must not open a browser`)
    assert.notEqual(result.skillId, 'web', phrase)
    if (result.handled) assertCleanReply(assert, result.answer)
  }
})

test('web.skill browser launch failure defers to DSH without leaking internals', async (t) => {
  const { automation, launcher } = makeAutomation(t, {
    launcherOptions: { openUriError: new Error('spawn failed at C:\\secret\\explorer.exe') },
  })
  const site = await automation.handle('打开百度')
  assert.equal(site.handled, false)
  assert.equal(site.fallbackToDsh, true)
  assert.equal(site.skillId, 'web')
  assert.equal(site.reason, 'launch-failed')
  assert.equal(site.answer, undefined)
  assert.deepEqual(Object.keys(site).sort(), ['fallbackToDsh', 'handled', 'ms', 'reason', 'skillId'])

  const search = await automation.handle('搜索一下天气')
  assert.equal(search.handled, false)
  assert.equal(search.fallbackToDsh, true)
  assert.equal(search.skillId, 'web')
  assert.equal(search.reason, 'launch-failed')
  assert.equal(search.answer, undefined)
  assert.equal(callsOf(launcher, 'openUri').length, 2)
  assert.equal(JSON.stringify(site).includes('secret'), false)
  assert.equal(JSON.stringify(search).includes('secret'), false)
})

test('web.skill truncates very long search queries in the spoken reply', async (t) => {
  const { automation, launcher } = makeAutomation(t)
  const longQuery = '这是一个很长很长的搜索词'.repeat(5)
  const result = await automation.handle(`搜索一下${longQuery}`)
  assert.equal(result.handled, true)
  assert.equal(result.skillId, 'web')
  assert.ok(result.answer.length <= 60)
  assertCleanReply(assert, result.answer)
  assert.equal(callsOf(launcher, 'openUri').length, 1)
})
