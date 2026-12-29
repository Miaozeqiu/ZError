import { parseToolArgs } from './toolArgs'
import { knownWebsite } from './websiteIdentity'

export type BrowserPageGoal = { url: string; text: string; hasAttachments?: boolean }

// Share the decision between the live prompt and discovery. A requested skill,
// a known site or a failed installation must keep its normal recovery path.
export function plainWebPage(goal: BrowserPageGoal | undefined,
  steps: readonly { name?: string; result?: string }[] = []) {
  if (!goal?.text || goal.hasAttachments || !/^https?:\/\//i.test(goal.url) || knownWebsite(goal.url) ||
      /登录|登陆|安装|仓库|适配|经验|技能|记住|记下|记录.*(流程|步骤|入口)|刷课|播放|监控|skill|login|sign in|install|remember/i.test(goal.text)) return false
  const entry = [...steps].reverse().find(step => step.name === 'browser_navigate' || step.name === 'browser_open_tab')
  const experience = parseToolArgs(entry?.result || '').website_experience
  return !experience || (typeof experience === 'object' && 'status' in experience && experience.status === 'unavailable')
}
