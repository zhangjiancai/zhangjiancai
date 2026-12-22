/**
 * 微信侧只渲染纯文本：Markdown 的 **、#、反引号、表格线不会变成样式，
 * 只会原样留在消息里（复制时也一起带走）。所以发出前做两件事：
 *
 *   1. 把回复拆成「正文段」和「代码块」两类；
 *   2. 正文去掉 Markdown 记号；代码块从 ``` 围栏里整块取出，单独作为一条消息发
 *      —— 不按 300 字切，切了就没法整段复制。
 *
 * 这样 Agent 输出什么格式都不影响微信里看到的样子。
 */

/** 代码部分最多多长还硬塞一条消息；超过才按行切（默认 2000 字符）。 */
export const DEFAULT_CODE_MAX_CHARS = 2000

/**
 * 按 ``` 围栏把文本拆成段。没有闭合的围栏按「后面全是代码」处理，
 * 避免漏掉闭合反引号时整段被当成正文、反引号残留在消息里。
 *
 * @param {string} text
 * @returns {{ kind: 'text' | 'code', lang: string, text: string }[]}
 */
export function splitSegments(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  let buffer = []
  let code = null

  const flushText = () => {
    const body = buffer.join('\n').trim()
    if (body) out.push({ kind: 'text', lang: '', text: body })
    buffer = []
  }
  const pushCode = () => {
    const body = code.lines.join('\n').replace(/^\n+|\n+$/g, '')
    if (body.trim()) out.push({ kind: 'code', lang: code.lang, text: body })
    code = null
  }

  for (const line of lines) {
    if (code === null) {
      const open = /^\s*```(.*)$/.exec(line)
      if (open) {
        flushText()
        code = { lang: open[1].trim(), lines: [] }
      } else {
        buffer.push(line)
      }
      continue
    }
    if (/^\s*```\s*$/.test(line)) {
      pushCode()
      continue
    }
    code.lines.push(line)
  }

  if (code !== null) pushCode()
  flushText()
  return out
}

/**
 * 去掉 Markdown 记号，保留可读文本。
 * 只处理行内/行首记号；代码块应该先用 splitSegments 摘出去，
 * 否则 `**`、`#` 这类出现在代码里的字符也会被误伤。
 *
 * @param {string} markdown
 * @returns {string}
 */
export function toPlainText(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n')
  const out = []

  for (const raw of lines) {
    let line = raw
    // 空行保留（后面统一压缩连续空行）
    if (!line.trim()) {
      out.push('')
      continue
    }
    // 分隔线 --- / *** / ___
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) continue
    // 标题 ### x -> x
    line = line.replace(/^\s{0,3}#{1,6}\s+/, '')
    // 引用 > x -> x
    line = line.replace(/^\s{0,3}>\s?/, '')
    // 表格：丢掉 |---| 分隔行，其余行把竖线换成间隔点
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
      if (cells.every(cell => /^:?-{2,}:?$/.test(cell))) continue
      out.push(cells.join(' · '))
      continue
    }
    // 无序列表 - x / * x / + x -> · x
    line = line.replace(/^\s*[-*+]\s+/, '· ')
    out.push(line)
  }

  let text = out.join('\n')

  // 图片 ![alt](url) -> [图片] alt
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt) => (alt ? '[图片] ' + alt : '[图片]'))
  // 链接 [文字](url) -> 文字（url）
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1（$2）')
  // 行内代码 `x` -> x
  text = text.replace(/`([^`\n]+)`/g, '$1')
  // 粗体 / 斜体 / 删除线
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '$1')
  text = text.replace(/__([^_\n]+)__/g, '$1')
  text = text.replace(/~~([^~\n]+)~~/g, '$1')
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2')
  // 中文里几乎不会用 _斜体_；只处理两侧不是字母数字的情况，避免拆坏 WECHAT_ALLOW 这类标识符
  text = text.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1$2')
  // 没配对的残留记号
  text = text.replace(/\*\*/g, '')
  text = text.replace(/[ \t]+$/gm, '')
  text = text.replace(/\n{3,}/g, '\n\n')

  return text.trim()
}
