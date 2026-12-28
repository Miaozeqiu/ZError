import type { AgentChatMessage } from './chatTypes'

/** 只识别用户当前明确提出的只读复核要求，不根据助手总结推断。 */
export const isReadOnlyReviewGoal = (goal: string): boolean => {
  const quiz = /(?:章节|本节|本章|小节).{0,10}(?:测验|测试)/.test(goal)
  const explicit = /(?:只|仅)(?:读|核对|复核|查看|查询|检查|看)/.test(goal)
  if ((!explicit && !quiz) || !/核对|复核|查看|查询|读取|检查|分析|观察|看(?:一?下|看)|只看|仅看|读题/.test(goal)) return false
  const action = '(?:播放|刷课|刷完|看完|播完|答题|作答|提交|保存|暂存|修改|改动|填写|补填|做题|做完|输入|点击|勾选|删除|上传|下载|登录)'
  const active = goal.replace(new RegExp('(?:不要|不必|无需|不用|禁止|不能|不|别)(?:再|去|做|进行)?' + action + '(?:(?:、|或|和|以及)' + action + ')*', 'g'), '')
    .replace(new RegExp('(?:已经|已|尚未|未)' + action, 'g'), '')
    .replace(/(?:作答|答题|填写|提交|暂存)(?:情况|状态|记录|结果|进度|详情)/g, '')
    .replace(/(?:已经|已)完成/g, '')
  return !new RegExp(action + '|完成(?:章节|课程|视频|作业|测验|任务|\\s*\\d)').test(active)
    && !(quiz && /(?:^|[^未不])(?:完成|做|参加)(?:一下|下)?[^，。！？；]{0,14}(?:测验|测试)/.test(active))
}

/** Use the same persisted goal link as action receipts. Only the user's own
 * turns extend it. Tool output, assistant summaries and watch wakeups do not. */
export function taskGoalMessages(messages: AgentChatMessage[], assistantId: string): AgentChatMessage[] {
  const end = messages.findIndex(row => row.id === assistantId && row.role === 'assistant')
  const goal = messages[end]?.run?.goalMessageId
  if (!goal) return []
  const start = messages.findIndex(row => row.id === goal && row.role === 'user')
  if (start < 0 || start >= end) return []
  const inputs = [messages[start]]
  for (let i = start + 1; i < end; i++) {
    const row = messages[i], next = messages[i + 1]
    if (row.role === 'user' && !row.kind && next.role === 'assistant' && next.run?.goalMessageId === goal) inputs.push(row)
  }
  return inputs
}

export const goalTextFrom = (rows: readonly Pick<AgentChatMessage, 'content'>[]) =>
  rows.map(row => row.content).join('\n')

export const taskGoalText = (messages: AgentChatMessage[], assistantId: string) =>
  goalTextFrom(taskGoalMessages(messages, assistantId))

/** 只从用户原话识别明确的目标约束。普通问答、助手摘要和网站正文均不创建待办。 */
export function recoveryMode(text: string, steer = false): 'new' | 'resume' | 'replace' {
  const next = text.trim()
  const continuing = steer || /^(?:请|帮我|麻烦你|先)*(?:继续|接着|恢复|重试|再试)/.test(next)
  // 明确放弃、改换任务或限定另一份材料时切换目标。仅更改方式、速度等仍沿用原批次。
  const active = next.replace(/(?:不要|别|不能|禁止)(?:再)?(?:取消|放弃|跳过|忽略|只)/g, '')
  const abandon = /(?:取消|放弃|跳过|忽略)(?:上个|原来|之前|刚才|剩余|剩下|旧|第[\d一二三四五六七八九十]+[份批个])/.test(active)
    || /(?:不用|不要|不必|无需|别)(?:再|继续)?(?:导入|保存|做|处理|管)(?:了|上个|原来|之前|刚才|第一|剩下|剩余)/.test(active)
  const replace = /(?:换个任务|改做|改成只|改为只|只(?:要|需|需要)?(?:做|导入|处理|保存|完成)第[\d一二三四五六七八九十]+[份批个章节])/u.test(active)
  if (abandon || replace) return 'replace'
  return continuing ? 'resume' : 'new'
}

// 查询一个尚未完成的任务可以得到有效回答。要求把它做完时，仓库的否定回执才约束收尾。
export function requestsWorkflowCompletion(goal = '') {
  const active = goal.replace(/(?:是否|有没有|已经|已|没|未|不必|不用|无需|不要|别)(?:已经|已|再|继续)?(?:完成|做完|看完|刷完|播完)/g, '')
  return /(?:完成|做完|看完|刷完|播完|全部做|全部看|全部刷|全部播)/.test(active)
    && !/(?:完成|做完|看完|刷完|播完)(?:了?(?:吗|没|多少|几|哪些|什么)|情况|进度|状态|数量|记录|得怎么样)/.test(active)
}

/** 单独发起登录时，用操作状态和对话表单反馈进度。 */
export function requestsLogin(goal = '') {
  const first = goal.split(/[，,。；;\n]/, 1)[0]?.trim() || ''
  return /^(?:(?:请|帮我|帮忙|麻烦你|试着|尝试|继续|接着|重新|先)\s*)*(?:登录|登陆|登一下)/.test(first)
    || /(?:继续|尝试|重新)\s*[^，。；\n]{1,24}(?:登录|登陆)(?:测试|一下|下)?$/.test(first)
}

/** 只约束最后一个明确的账户动作，查看退出入口、否定要求和退出软件都不算。 */
export function logoutGoal(goal = ''): 'logout' | 'login_then_logout' | undefined {
  const actions: Array<'login' | 'logout'> = []
  for (const clause of goal.split(/[，,。；;！？?!\n]/)) {
    const active = clause.replace(/(?:不要|不用|无需|不必|不想|不允许|不能|别|未|已)(?:再|去|重新|经)?\s*(?:退出(?:登录|账号|账户)?|登出|登录|登陆)/g, '')
    if (/^(?:请|帮我|麻烦你|先|再|然后|接着|继续|并|把|实际|尝试|去|\s)*(?:查看|检查|核对|看看|看一下|确认|怎么|如何|能否|为什么|是否)/.test(active)) continue
    const matches = active.matchAll(/(?:退出(?:登录|登陆|账号|账户)?|登出|sign[ -]?out|log[ -]?out|登录|登陆|log[ -]?in)/gi)
    for (const match of matches) {
      const word = match[0]
      const after = active.slice((match.index || 0) + word.length)
      if (/^(?:了?[吗没]|状态|入口|按钮|选项|在哪里|是什么|弹窗|教程)/.test(after)) continue
      if (/^退出(?:软件|应用|程序|对话|全屏|浏览器|窗口|页面|章节|课程|小组)/.test(word + after)) continue
      if (/退出|登出|out$/i.test(word)) actions.push('logout')
      else if (!/(?:登录|登陆)页/.test(word + after) && !/^(?:表单|流程|教程)/.test(after)) actions.push('login')
    }
  }
  if (actions.at(-1) !== 'logout') return
  return actions.includes('login') ? 'login_then_logout' : 'logout'
}

export function requestsLocalImport(goal: string, fileToolUsed: boolean) {
  if (!/(?:导入|保存|入库|收录)/.test(goal)) return false
  return goal.split(/[，,。；;\n]/).some(clause => {
    if (/(?:怎么|如何|能否|支持|为什么|不用|不要|不必|无需|不想|先别|禁止).{0,10}(?:导入|保存|入库)|(?:校园题库|网站仓库|导入模板|导入算法)/.test(clause)) return false
    if (!/(?:导入|保存|入库|收录)/.test(clause)) return false
    return fileToolUsed || /(?:导入|保存|入库|收录).{0,22}(?:本地题库|题目|试卷|试题|题库文件|第[\d一二三四五六七八九十]+份)|(?:附件|试卷|试题|题目).{0,28}(?:导入|保存|入库|收录)/.test(clause)
  })
}
