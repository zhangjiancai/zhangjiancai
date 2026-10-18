/**
 * 从一条微信消息的开头识别「显式指定工作区」。
 *
 *  在 wechat-todo 工作区 修一下登录页
 *  在WeChat-ToDo工作区里，跑一下构建
 *  @deepseek-harness 看一下工作区列表
 *
 * 只认消息开头的这两种形式；其余消息返回 null，交给调用方按「当前工作区」处理。
 * 这样不需要让模型猜工作区，也就不会把普通消息误路由到别的项目。
 */

import { existsSync, statSync } from 'node:fs'
import { basename, isAbsolute, resolve } from 'node:path'
import { homedir } from 'node:os'

/** 去掉包裹名称的引号/括号，保留大小写（路径在 Windows 上不区分大小写，但别处未必）。 */
function stripWrappers(value) {
  return String(value ?? '')
    .trim()
    .replace(/^[「『“"'【\[]+/u, '')
    .replace(/[」』”"'】\]]+$/u, '')
    .trim()
}

/** 比较用的规范化：去包裹、去首尾空白、忽略大小写。 */
function normalize(value) {
  return stripWrappers(value).toLowerCase()
}

/** 名称 -> 路径：工作区标题或目录名精确匹配；重名视为未命中，避免猜错。 */
function byTitleOrDir(name, workspaces) {
  const needle = normalize(name)
  if (!needle) return ''
  const hits = workspaces.filter(row =>
    normalize(row.title) === needle || normalize(basename(row.path)) === needle)
  return hits.length === 1 ? hits[0].path : ''
}

/** 路径 -> 已存在的目录：支持绝对路径、~、相对当前工作区。 */
function byDirectoryPath(name, current) {
  let text = String(name ?? '').trim().replace(/^"(.*)"$/, '$1')
  if (!text) return ''
  if (text === '~') text = homedir()
  else if (text.startsWith('~/') || text.startsWith('~\\')) text = resolve(homedir(), text.slice(2))
  else if (!isAbsolute(text)) text = resolve(current || process.cwd(), text)
  try {
    return existsSync(text) && statSync(text).isDirectory() ? resolve(text) : ''
  } catch {
    return ''
  }
}

/** 像工作区名/路径的 ASCII 串；用来区分「用户写错了名字」和「这只是普通中文句子」。 */
function looksLikeWorkspaceToken(name) {
  return /^[A-Za-z0-9._\\/:~ -]{1,120}$/.test(name)
}

/**
 * 解析消息开头的工作区寻址。
 *
 * @param {string} text 原始消息
 * @param {{title: string, path: string}[]} workspaces 已登记的工作区
 * @param {string} [current] 当前工作区（解析相对路径用）
 * @returns {{workspace: string, name: string, text: string} |
 *           {workspace: '', name: string, text: string, unknown: true} |
 *           null}
 */
export function parseAddressedWorkspace(text, workspaces, current = '') {
  const raw = String(text ?? '')
  let name = ''
  let rest = ''
  let matched = false

  // 中文形式：在 <名称> 工作区 [里|中|内] [，：] <任务>
  const cn = /^\s*在\s*([\s\S]+?)\s*工作区\s*(?:里|中|内)?\s*[，,、:：.。]?\s*([\s\S]*)$/u.exec(raw)
  if (cn) {
    name = cn[1]
    rest = cn[2]
    matched = true
  } else {
    // 简写形式：@<名称> <任务>（只认 @，避免把 Markdown 的 # 当指令）
    const at = /^\s*@\s*([^\s，,、:：.。]{1,120})\s*[，,、:：.。]?\s*([\s\S]*)$/u.exec(raw)
    if (at) {
      name = at[1]
      rest = at[2]
      matched = true
    }
  }

  if (!matched) return null

  const token = stripWrappers(name)
  if (!token) return null

  const path = byTitleOrDir(token, workspaces) || byDirectoryPath(token, current)
  if (path) return { workspace: path, name: token, text: rest.trim() }

  // 名字没命中：只有看起来像工作区名/路径时才回「找不到」，
  // 否则当作普通句子（例如「在工作中，工作区的事…」），继续交给模型。
  if (looksLikeWorkspaceToken(token)) {
    return { workspace: '', name: token, text: rest.trim(), unknown: true }
  }
  return null
}
