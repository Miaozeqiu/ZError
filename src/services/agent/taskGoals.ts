import type { AgentChatMessage } from './chatTypes'

// Keep quoted examples, course names and code in the model's input verbatim.
// They must not select a different policy or cancel a task on their own.
const directives = (text: string) => text.replace(/“[^”]*”|「[^」]*」|《[^》]*》|"[^"\n]*"|`[^`]*`/gu, ' ')

/** 只对明确限定为只读的请求附加核验要求。题型、课程名和章节名都不能决定任务类型。 */
export const isReadOnlyReviewGoal = (text: string): boolean => {
  const goal = directives(text)
  if (!/(?:只|仅)(?:核对|复核|查看|查询|检查|看)/.test(goal) &&
    !/(?:只|仅)读(?:模式下)?(?:地)?(?:核对|复核|查看|查询|读取|检查|分析|观察|看|读题)/.test(goal)) return false
  const action = '(?:播放|刷课|刷完|看完|播完|答题|作答|提交|保存|暂存|修改|改动|填写|补填|做题|做完|输入|点击|勾选|删除|上传|下载|登录)'
  const active = goal.replace(new RegExp('(?:不要|不必|无需|不用|禁止|不能|不|别)(?:再|去|做|进行)?' + action + '(?:(?:、|或|和|以及)' + action + ')*', 'g'), '')
    .replace(new RegExp('(?:已经|已|尚未|未)' + action, 'g'), '')
    .replace(/(?:作答|答题|填写|提交|暂存)(?:情况|状态|记录|结果|进度|详情)/g, '')
    .replace(/(?:已经|已)完成/g, '')
  return !new RegExp(action + '|完成(?:章节|课程|视频|作业|测验|任务|\\s*\\d)').test(active)
}

/** Use the same persisted goal link as action receipts. Only the user's own
 * turns extend it. Tool output, assistant summaries and watch wakeups do not. */
export function taskGoalMessages(messages: AgentChatMessage[], assistantId: string): AgentChatMessage[] {
  const end = messages.findIndex(row => row.id === assistantId && row.role === 'assistant')
  const goal = messages[end]?.run?.goalMessageId
  if (!goal) return []
  const start = messages.findIndex(row => row.id === goal && row.role === 'user')
  if (start < 0 || start >= end || messages[start].kind || messages[start].inputUnavailable) return []
  const inputs = [messages[start]]
  for (let i = start + 1; i < end; i++) {
    const row = messages[i], next = messages[i + 1]
    if (row.role === 'user' && !row.kind && !row.inputUnavailable && next.role === 'assistant' && next.run?.goalMessageId === goal) inputs.push(row)
  }
  return inputs
}

export const goalTextFrom = (rows: readonly Pick<AgentChatMessage, 'content'>[]) =>
  rows.map(row => row.content).join('\n')

export const taskGoalText = (messages: AgentChatMessage[], assistantId: string) =>
  goalTextFrom(taskGoalMessages(messages, assistantId))

/** Only the last interrupted interactive turn can be explicitly resumed.
 * A completion, background wakeup or CLI tool result invalidates a stale button. */
export function resumableTurn(messages: AgentChatMessage[]) {
  const last = messages.at(-1)
  if (!last || last.role !== 'assistant' || last.kind || !last.run || last.status === 'streaming'
    || last.stopReason === 'steer' || !['failed', 'blocked', 'interrupted'].includes(last.run.status)) return
  const input = messages.at(-2)
  if (input?.role !== 'user' || input.kind || input.inputUnavailable || !taskGoalMessages(messages, last.id).length) return
  return last.id
}

// Short chat commands remain convenient on the keyboard. Never match a word
// inside an ordinary sentence, quotation, URL or question to *activate* a task.
const resumeCommands = new Set([
  '继续', '继续吧', '请继续', '帮我继续', '麻烦你继续', '继续上次的任务',
  '接着来', '接着看', '重试', '再试一次', '请再试一次', 'continue', 'resume', 'retry',
])

export function recoveryMode(text: string, steer = false): 'new' | 'resume' | 'replace' {
  const next = text.trim()
  const clause = next.split(/[,，。!！;；\n]/u, 1)[0].trim().toLowerCase()
  const head = clause.startsWith('接着看 ') ? '接着看' : clause
  if (head === '换个任务') return 'replace'
  if (!steer && !resumeCommands.has(head)) return 'new'
  // 明确放弃、改换任务或限定另一份材料时切换目标。仅更改方式、速度等仍沿用原批次。
  const active = directives(next).replace(/(?:不要|别|不能|禁止)(?:再)?(?:取消|放弃|跳过|忽略|只|换个任务|改做)/g, '')
  const abandon = /(?:取消|放弃|跳过|忽略)(?:上个|原来|之前|刚才|剩余|剩下|旧|第[\d一二三四五六七八九十]+[份批个])/.test(active)
    || /(?:不用|不要|不必|无需|别)(?:再|继续)?(?:导入|保存|做|处理|管)(?:了|上个|原来|之前|刚才|第一|剩下|剩余)/.test(active)
  const replace = /(?:换个任务|改做|改成只|改为只|只(?:要|需|需要)?(?:做|导入|处理|保存|完成)第[\d一二三四五六七八九十]+[份批个章节])/u.test(active)
  if (abandon || replace) return 'replace'
  return 'resume'
}
