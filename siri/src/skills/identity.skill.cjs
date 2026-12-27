'use strict'

/**
 * identity.skill.cjs — greetings, self-introduction, capability help, thanks
 * and "退下" (dismiss). Short, speakable Chinese; the persona is always Siri.
 */

const { prepareText } = require('./lib/text.cjs')

const GREETING_RE = /^(?:你好|您好|嗨|哈喽|哈啰|hi|hello|hey|在吗|在不在|在嘛|siri|siri你好|你好siri|嗨siri|hisiri|heysiri|hellosiri|早上好|早安|上午好|中午好|下午好|晚上好|早)(?:呀|啊|哇|哦)?$/i
const NIGHT_RE = /^晚安(?:呀|啦|了)?$/u
const WHO_RE = /^(?:你是谁|你是哪位|你叫什么(?:名字)?|介绍一下你自己|介绍一下你|你是干什么的|你是什么助手|你是什么|whoareyou|whatareyou)(?:呀|啊)?$/i
const HELP_RE = /^(?:你能做什么|你会做什么|你能干什么|你会干什么|你会什么|你有什么功能|有什么功能|你能帮我做什么|你可以做什么|你能帮我干什么|怎么用|怎么使用|使用帮助|帮助|help|使用说明)(?:呀|啊)?$/i
const THANKS_RE = /^(?:谢谢|谢谢你|谢啦|谢了|多谢|感谢|感谢你|thanks|thankyou|thx|辛苦了)(?:啦|呀|了)?$/i
const DISMISS_RE = /^(?:退下|你先退下|你退下|先退下|退到一边|你可以退下了|你可以走了|你走吧|先这样|没事了|没有事了|你先休息吧|去休息吧|休息吧|下去吧|下吧|再见|拜拜|byebye|bye|先休息)(?:啦|了|吧)?$/i

const REPLIES = Object.freeze({
  greeting: '我在。有什么想让我做的，直接说就行。',
  night: '晚安。我会安静地守在这里。',
  who: '我是 Siri，住在你屏幕边上的桌面助手。能帮你打开应用、打开网站、查时间，也能陪你聊天。',
  help: '我可以帮你打开应用、打开网站、搜索、查时间和日期，还能锁屏。别的也可以直接问我。',
  thanks: '不客气。能帮上忙就好。',
  dismiss: '好的，我先退到一边。需要我的时候再叫我。',
})

function match(rawText) {
  const text = prepareText(rawText)
  if (!text) return null
  // Compare without spaces/punctuation so "嗨，Siri" and "Hi Siri" both work.
  const compact = text.toLowerCase().replace(/[\s,，、:：!！~～?？。.]+/gu, '')
  if (GREETING_RE.test(compact)) return { kind: 'greeting' }
  if (NIGHT_RE.test(compact)) return { kind: 'night' }
  if (WHO_RE.test(compact)) return { kind: 'who' }
  if (HELP_RE.test(compact)) return { kind: 'help' }
  if (THANKS_RE.test(compact)) return { kind: 'thanks' }
  if (DISMISS_RE.test(compact)) return { kind: 'dismiss' }
  return null
}

function execute(ctx) {
  const kind = ctx.match && ctx.match.kind
  const answer = REPLIES[kind]
  if (!answer) return { handled: false }
  if (kind === 'dismiss') {
    return { answer, data: { kind, action: 'hide' } }
  }
  return { answer, data: { kind } }
}

module.exports = {
  id: 'identity',
  name: '身份与寒暄',
  priority: 90,
  description: '问候、你是谁、你能做什么、谢谢、退下。',
  match,
  execute,
}
