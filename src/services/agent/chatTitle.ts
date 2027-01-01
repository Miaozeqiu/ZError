import type { AgentChatMessage, AgentChatSession } from './chatTypes'
import { parseMessageParts } from './folderTokens'
import { redactText, UNBOUND_SITE_CREDENTIAL, UNSAVED_CREDENTIAL } from '../security/secretRedaction'

const hostname = (value: string) => {
  try {
    const url = new URL(value)
    return /^https?:$/.test(url.protocol) ? url.hostname : ''
  } catch { return '' }
}

export const cliToolTitle = (name: string, args: { url?: unknown }) => {
  const host = name === 'browser_navigate' && typeof args?.url === 'string' && hostname(args.url)
  return host ? '打开 ' + host : 'CLI · ' + name
}

// 标题仅使用用户可见的文本和附件名。不要展开目录路径、密钥占位符或模型专用指令。
const withoutHandles = (value: string) => redactText(value)
  .replaceAll(UNBOUND_SITE_CREDENTIAL, '')
  .replaceAll(UNSAVED_CREDENTIAL, '')
  .replace(/\{\{(?:secret|folder):[^}]*(?:\}\}|$)/gi, '')
const clean = (value: string) => withoutHandles(value)
  .replace(/(?:https?|file):\/\/[^\s，。！？、]+/gi, hostname)
  .replace(/(?:[a-z]:[\\/]|\\\\|\/(?:Users|home|tmp|var)\/)[^\s，。！？、]+/gi, '')
  .replace(/\b(?:file|folder|subject)_id\s*=\s*[\w-]+/gi, '')
  .replace(/(?:密码|口令|验证码|密钥|api[_ -]?key|password|token)(?:\s*[:：=是为]\s*|\s+(?=[A-Za-z0-9]))[^\n]+|bearer\s+\S+/gi, '')
  .replace(/[\w.+-]+@[\w.-]+\.\w+|\d{11,}|(?:sk-|ghp_)[\w-]{10,}/gi, '')
  .replace(/\s+/g, ' ').trim()

function topicText(message: AgentChatMessage) {
  const first = message.quotes?.[0] ?? message.quizOptionQuotes?.[0]
  return String(message.content || (typeof first === 'string' ? first : first?.question) || '')
}

// Collect only visible fields. A title model must never see a clipped prefix of a
// secret, even when summarising an older conversation with today's vault.
export function titleInput(message: AgentChatMessage) {
  const files = (message.attachments || [])
    .filter(item => item?.fileName && item.kind !== 'image' && !item.imageUrl && !item.imageRef)
    .slice(0, 3).map(item => String(item.fileName))
  const text = parseMessageParts(topicText(message)).map(part => part.type === 'folder' ? part.folderName : part.text).join('')
  return { text, files }
}

export function cleanTitleInput(input: ReturnType<typeof titleInput>) {
  const text = clean(withoutHandles(input.text).slice(0, 2000))
  const files = input.files.map(name => clean(withoutHandles(name).split(/[\\/]/).pop() || '').slice(0, 80)).filter(Boolean)
  return { text, files }
}

export const titleTopic = (message: AgentChatMessage) => cleanTitleInput(titleInput(message))

export const isTopicMessage = (message: AgentChatMessage) =>
  message.role === 'user' && !message.kind && !message.inputUnavailable &&
  !/^(?:你好|您好|嗨|hi|hello|继续|好的?|嗯|ok|谢谢)[！!。.?？\s]*$/i.test(message.content || '')

export function localChatTitle(message: AgentChatMessage) {
  const { text, files } = titleTopic(message)
  const file = files[0]?.replace(/\.[a-z0-9]{1,6}$/i, '')
  const target = text.match(/「([^」]{1,40})」\s*文件夹/)?.[1]
  if ((file || target) && /导入|入库/.test(text)) {
    const name = target || file || ''
    // 同一份文件反复导入不同批次时，优先保留文件名和末尾的批次号。
    const batch = file && name.startsWith(file) && name.slice(file.length).match(/^[-_].+[-_](\d[\w-]*)$/)
    return '导入 ' + (batch ? file + ' · ' + batch[1] : name)
  }
  const topic = text.replace(/^(?:你好|您好|嗨|hello|hi)[，,。！!]\s*/i, '').split(/[，。！？；!?]/, 1)[0]
    .replace(/^(?:请问|请你|请|麻烦你|麻烦|能不能|可以)?\s*(?:帮我|给我|我想要?|我要)?\s*(?:看一下|看下|做一下|做下|把|将)?\s*/, '')
    .replace(/^(?:can you |could you |please )+/i, '')
    .replace(/的(?=作业|任务|章节|课程|题目|文件|目录|\s+[a-z0-9])/gi, '')
    .replace(/(?:做一下|做下|一下)吧?$|吧$/, '').trim()
  const label = file && !topic.includes(file) ? file + (topic ? ' · ' + topic : '') : topic || text || '新对话'
  return Array.from(label).slice(0, 40).join('')
}

/** 只迁移旧版明确的占位标题。恢复历史时不请求模型，也不改变会话排序。 */
export function restoreChatTitle(session: AgentChatSession) {
  if (session.parentId || session.titleSource === 'custom' || session.titleSource === 'model') return
  const first = session.messages[0]
  if (first?.kind === 'tool' && session.title === 'CLI · browser_navigate') {
    const step = first.steps[0]
    if (step?.name !== 'browser_navigate') return
    try {
      session.title = cliToolTitle(step.name, JSON.parse(step.arguments || '{}'))
      session.titleSource = 'local'
    } catch { /* 旧记录可能未保留参数。 */ }
    return
  }
  if (first?.role !== 'user' || first.kind || first.inputUnavailable) return
  const text = topicText(first)
  const current = session.title
  if (!session.titleSource && current && current !== '新对话' && current !== text.slice(0, 24) && current !== text.slice(0, 40)
    && !first.attachments?.some(item => item?.fileName === current || item?.folderPath === current)) return
  session.title = localChatTitle(session.messages.find(isTopicMessage) || first)
  session.titleSource = 'local'
}

export function parseChatTitle(output: string) {
  const title = output.trim().replace(/^(?:会话标题|标题|title)\s*[:：]\s*/i, '')
    .replace(/^[“"「]+|[”"」。！!]+$/g, '').trim()
  if (!title || /[\r\n<>{}\[\]]|^#|^\*|https?:\/\/|^(?:新对话|对话|未命名|无标题|New Chat|Untitled)$/i.test(title)) return ''
  if (clean(title) !== title || Array.from(title).length > 36) return ''
  return title
}
