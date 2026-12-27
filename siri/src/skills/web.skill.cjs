'use strict'

/**
 * web.skill.cjs — open well-known websites / domains, and explicit web searches
 * ("搜索…", "搜一下…", "百度一下…") in the default browser.
 *
 * Deliberately NOT matched: "查一下…", "找一下…" and other knowledge questions —
 * those stay with DSH. "打开…" only matches a known site alias or a real domain
 * / URL; everything else falls through to app.skill or DSH.
 */

const { commandCandidates, stripTrailingParticles, normalizeKey } = require('./lib/text.cjs')
const { DEFAULT_SEARCH_URL_TEMPLATE } = require('../main/automation/apps.cjs')

const MAX_QUERY_LENGTH = 200
const MAX_URL_LENGTH = 2048

const SEARCH_RE = /^(?:(?:在浏览器里|在百度上|在谷歌上|在必应上|用浏览器|用百度|用谷歌|用必应|用\s*bing|用\s*google)\s*)?(?:搜索|搜一下|搜一搜|搜搜|百度一下|百度搜索|百度搜一下|谷歌一下|谷歌搜索|谷歌搜一下|google一下|google搜索|必应一下|必应搜索|bing一下|bing搜索|上网搜索|上网搜一下|网页搜索|网页搜一下)\s*(?:一下)?\s*(.*)$/iu
const OPEN_RE = /^(?:打开|访问|进入|前往|跳到|逛逛|逛一下)\s*(.+)$/u

const SITE_ALIASES = [
  { name: '百度', url: 'https://www.baidu.com/', keys: ['百度', 'baidu', '百度首页'] },
  { name: '必应', url: 'https://www.bing.com/', keys: ['必应', 'bing'] },
  { name: '谷歌', url: 'https://www.google.com/', keys: ['谷歌', 'google'] },
  { name: '百度翻译', url: 'https://fanyi.baidu.com/', keys: ['百度翻译'] },
  { name: '百度地图', url: 'https://map.baidu.com/', keys: ['百度地图'] },
  { name: '高德地图', url: 'https://www.amap.com/', keys: ['高德地图', '高德'] },
  { name: '淘宝', url: 'https://www.taobao.com/', keys: ['淘宝', '淘宝网'] },
  { name: '天猫', url: 'https://www.tmall.com/', keys: ['天猫', '天猫商城'] },
  { name: '京东', url: 'https://www.jd.com/', keys: ['京东', '京东商城'] },
  { name: '拼多多', url: 'https://www.pinduoduo.com/', keys: ['拼多多'] },
  { name: '哔哩哔哩', url: 'https://www.bilibili.com/', keys: ['哔哩哔哩', '哔哩', 'b站', 'bilibili'] },
  { name: '知乎', url: 'https://www.zhihu.com/', keys: ['知乎'] },
  { name: '微博', url: 'https://weibo.com/', keys: ['微博', '新浪微博'] },
  { name: '抖音', url: 'https://www.douyin.com/', keys: ['抖音'] },
  { name: '小红书', url: 'https://www.xiaohongshu.com/', keys: ['小红书'] },
  { name: '腾讯视频', url: 'https://v.qq.com/', keys: ['腾讯视频'] },
  { name: '爱奇艺', url: 'https://www.iqiyi.com/', keys: ['爱奇艺'] },
  { name: '优酷', url: 'https://www.youku.com/', keys: ['优酷'] },
  { name: 'QQ邮箱', url: 'https://mail.qq.com/', keys: ['qq邮箱', 'qq邮箱网页版'] },
  { name: '网易邮箱', url: 'https://mail.163.com/', keys: ['网易邮箱', '163邮箱'] },
  { name: 'Gmail', url: 'https://mail.google.com/', keys: ['gmail', '谷歌邮箱'] },
  { name: 'GitHub', url: 'https://github.com/', keys: ['github', 'git hub'] },
  { name: '豆瓣', url: 'https://www.douban.com/', keys: ['豆瓣'] },
  { name: '今日头条', url: 'https://www.toutiao.com/', keys: ['今日头条', '头条'] },
  { name: '12306', url: 'https://www.12306.cn/', keys: ['12306', '铁路12306'] },
  { name: '网易', url: 'https://www.163.com/', keys: ['网易', '网易首页'] },
  { name: '新浪', url: 'https://www.sina.com.cn/', keys: ['新浪', '新浪首页'] },
]

const ALIAS_MAP = new Map()
for (const alias of SITE_ALIASES) {
  for (const key of alias.keys) ALIAS_MAP.set(normalizeKey(key), alias)
}

function cleanupSiteTarget(raw) {
  let text = String(raw ?? '').trim()
  text = text.replace(/^[“”"'‘’「」『』《》<>]+|[“”"'‘’「」『』《》<>]+$/gu, '').trim()
  return text.replace(/\s+/gu, ' ').trim()
}

/** All spelling variants worth trying for a website target. */
function siteCandidates(raw) {
  const base = cleanupSiteTarget(raw)
  const list = []
  const add = (value) => {
    const key = String(value ?? '').trim()
    if (key && !list.includes(key)) list.push(key)
  }
  add(base)
  add(stripTrailingParticles(base))
  for (const source of [base, stripTrailingParticles(base)]) {
    let trimmed = source
    for (let i = 0; i < 2; i += 1) {
      const next = trimmed.replace(/(?:网站|网页|官网|首页|主页)$/u, '').trim()
      if (!next || next === trimmed) break
      trimmed = next
      add(trimmed)
      add(stripTrailingParticles(trimmed))
    }
  }
  return list
}

/**
 * Accept only real http(s) URLs / domains. Returns the canonical href or null.
 * Scheme-less input is treated as https. Rejects userinfo@host, bare words,
 * other schemes (javascript:, file:, ftp:…) and whitespace-containing text.
 */
function normalizeHttpUrl(raw) {
  let text = cleanupSiteTarget(raw)
  if (!text || /\s/u.test(text) || text.length > MAX_URL_LENGTH) return null
  if (/^[a-z][a-z0-9+.-]*:/iu.test(text)) {
    if (!/^https?:\/\//iu.test(text)) return null
  } else {
    text = `https://${text}`
  }
  let url
  try { url = new URL(text) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  const host = url.hostname.toLowerCase()
  const isDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/iu.test(host)
  const isIPv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/u.test(host)
  if (!isDomain && !isIPv4) return null
  return url.href
}

function resolveSite(raw) {
  for (const candidate of siteCandidates(raw)) {
    const alias = ALIAS_MAP.get(normalizeKey(candidate))
    if (alias) return { name: alias.name, url: alias.url }
  }
  for (const candidate of siteCandidates(raw)) {
    const href = normalizeHttpUrl(candidate)
    if (href) {
      let host = href
      try { host = new URL(href).hostname.replace(/^www\./iu, '') } catch { /* keep href */ }
      return { name: host, url: href }
    }
  }
  return null
}

function buildSearchUrl(template, query) {
  const fallback = DEFAULT_SEARCH_URL_TEMPLATE
  let href = ''
  let parsed = null
  const candidates = [typeof template === 'string' && template.trim() ? template.trim() : '', fallback]
  for (const tpl of candidates) {
    if (!tpl || !tpl.includes('{query}')) continue
    try {
      const url = new URL(tpl.split('{query}').join(encodeURIComponent(query)))
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        parsed = url
        href = url.href
        break
      }
    } catch { /* try next template */ }
  }
  if (parsed) return href
  return fallback.split('{query}').join(encodeURIComponent(query))
}

function match(rawText) {
  for (const text of commandCandidates(rawText)) {
    if (!text) continue

    let m = text.match(SEARCH_RE)
    if (m) {
      let query = String(m[1] || '').trim().replace(/^[“”"'「」『』]+|[“”"'「」『』]+$/gu, '').trim()
      if (/^[吧呗呀啊哦嘛啦]+$/u.test(query)) query = ''
      if (query.length > MAX_QUERY_LENGTH) query = query.slice(0, MAX_QUERY_LENGTH)
      return { kind: 'search', query }
    }

    m = text.match(OPEN_RE)
    if (m) {
      const rawTarget = cleanupSiteTarget(m[1])
      if (!rawTarget) continue
      const site = resolveSite(rawTarget)
      if (site) return { kind: 'open', url: site.url, name: site.name }
    }
  }

  return null
}

function warn(ctx, message, error) {
  try {
    const detail = error && (error.code || error.message) ? `${error.code ? `[${error.code}] ` : ''}${error.message || ''}` : ''
    if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(`[web.skill] ${message}${detail ? `: ${detail}` : ''}`)
  } catch { /* logging is best effort */ }
}

function launchFailed() {
  // Uncertain execution -> let the DSH desktop agent (which has real tools) take over.
  return { handled: false, fallbackToDsh: true, reason: 'launch-failed' }
}

async function execute(ctx) {
  const matchResult = ctx.match || {}
  const launcher = ctx.launcher
  const config = ctx.config || {}

  if (matchResult.kind === 'search') {
    const query = String(matchResult.query || '').trim()
    if (!query) {
      return { answer: '你想搜索什么？', data: { kind: 'search', ok: false, reason: 'empty-query' } }
    }
    const url = buildSearchUrl(config.searchUrlTemplate, query)
    let opened
    try {
      opened = await launcher.openUri(url)
    } catch (error) {
      warn(ctx, 'openUri(search) failed', error)
      return launchFailed()
    }
    if (opened && opened.ok === false) return launchFailed()
    const shown = query.length > 30 ? `${query.slice(0, 30)}…` : query
    return { answer: `好的，正在帮你搜索「${shown}」。`, data: { kind: 'search', ok: true } }
  }

  if (matchResult.kind === 'open') {
    const name = matchResult.name || '网站'
    let opened
    try {
      opened = await launcher.openUri(matchResult.url)
    } catch (error) {
      warn(ctx, 'openUri(site) failed', error)
      return launchFailed()
    }
    if (opened && opened.ok === false) return launchFailed()
    return { answer: `好的，正在打开${name}。`, data: { kind: 'open', ok: true } }
  }

  return { handled: false }
}

module.exports = {
  id: 'web',
  name: '网站与网页搜索',
  priority: 80,
  description: '打开常用网站别名或域名；仅对明确的搜索指令使用默认浏览器搜索。',
  match,
  execute,
}
