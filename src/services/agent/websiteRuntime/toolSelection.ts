import type { AgentChatMessage } from '../chatTypes'
import { stepReceipt } from '../core/receipt'
import { recoveryMode, requestsLogin, requestsWorkflowCompletion } from '../taskGoals'
import { isWebsiteRuntimeToolName, type InstalledWebsiteTool } from './protocol'

// This only changes which schemas are advertised up front. All tool names
// remain discoverable and every call goes through the live registry.
export type WebsiteToolLookup = (name: string) => InstalledWebsiteTool | undefined
const complex = /(?:然后|之后|接着|继续|顺便|再帮|并|同时|登[录陆].{0,16}后|打开|切换|进入|执行|提交|填写|修改|保存|作答|答题|播放|下载|上传|删除|发布|回复|同步|导[入出]|退出|登出|翻页|点击|browser_site_|\b(?:and|then|click|submit|save|update|delete|open|write|play|upload)\b)/i
const lookup = /(?:查[看询找]|查一?下|列出|检查|核对|复核|看看|看一?下|只读|只看|有哪些|还有哪些|还在吗|有多少|到哪|几[门条项页]|什么状态|有没有|是否|\b(?:list|inspect|show|check|read|which|what)\b)/i
const advanced = new Set(['credentials.fill', 'credentials.request', 'document.fill', 'document.edit', 'browser.fill',
  'media.play', 'media.mute', 'model.generate', 'service.request', 'workflow.checkpoint'])
const action = '(?:打开|进入|提交|填写|修改|保存|播放|点击|登录|登陆|删除|作答|答题|上传|下载)'
// Only adjacent verbs share a negation. A comma or an intervening object
// may start another instruction, so keep the full catalog when in doubt.
const excludedActions = new RegExp('(?:不(?:要|用|得|必|能)?|无需|禁止|别|勿)(?:再|去)?' + action
  + '(?:(?:、|或|和|以及)' + action + ')*', 'g')
const existingStatus = /(?:已经|已|尚未|未)(?:提交|填写|保存|作答)的/g

export function initialWebsiteTools(names: string[], text: string, active?: AgentChatMessage, resolve?: WebsiteToolLookup): string[] {
  const goal = text.trim()
  if (!resolve || names.length < 9 || !goal || goal.length > 96) return names
  // A boundary such as “不进入详情” does not request a second action. Only
  // use this for ranking. The prompt and all authorization checks see the original.
  const requested = goal.replace(excludedActions, '').replace(existingStatus, '')
  if (recoveryMode(goal) !== 'new' || complex.test(requested) || requestsWorkflowCompletion(goal) || active?.run?.recoveredFrom || active?.awaitingVideo
    || active?.run?.usage?.rejectedTools || active?.run?.operations?.some(op => op.state === 'pending' || op.state === 'uncertain')) return names
  const login = requestsLogin(goal) && !lookup.test(goal) && !/[，,；;\n]/.test(goal)
  if (!login && !lookup.test(goal)) return names

  const site = resolve(names[0])
  if (!site || site.runtime.tools.length !== names.length) return names
  for (const step of active?.steps || []) {
    if (step.status === 'failed' || step.name === 'install_website_repository' || step.name === 'browser_workflows') return names
    if (!isWebsiteRuntimeToolName(step.name)) continue
    const { repository, workflowPending, result, ok, denied } = stepReceipt(step)
    if (!names.includes(step.name) || repository?.id !== site.siteId || repository.revision !== site.revision || repository.sha256 !== site.runtime.bundle.sha256
      || denied || ok === false || result?.ok === false || result?.pageLoadTimedOut || result?.loginRequired || result?.status === 'pending'
      || workflowPending || result?.workflowPending || result?.noProgress || result?.watching || result?.challenge) return names
  }
  const selected: string[] = []
  for (const name of names) {
    const entry = resolve(name)
    if (!entry || entry.authority !== site.authority || entry.siteId !== site.siteId || entry.revision !== site.revision) return names
    const { tool } = entry
    if (name.endsWith('__login') || tool.commands.includes('credentials.request')) {
      selected.push(name)
      continue
    }
    if (login) continue
    // Keep tools that also have an observation mode, even if they can write
    // when given additional arguments. The host still checks actual effects.
    const properties = tool.parameters.properties as Record<string, { type?: unknown }> | undefined
    const readEntry = properties?.read_only?.type === 'boolean'
      || /^(?:读取|只读|查看|查询|列出|检查|获取|搜索|观察)/.test(tool.description.trim())
      || /^(?:read|list|inspect|query|search|get|check)_/.test(tool.name)
    const requiresConfirmation = Array.isArray(tool.parameters.required) && tool.parameters.required.includes('confirm')
    if (!requiresConfirmation && (readEntry || !tool.commands.some(op => advanced.has(op)))) selected.push(name)
  }
  if (!selected.length || (!login && selected.every(name => name.endsWith('__login'))) || names.length - selected.length < 3) return names
  return selected
}
