import { cachedPageSnap, withoutInputValues } from '../browser/engine/pageSnap'
import { usablePage } from '../model/browserEvidence'
import { plainWebPage, type BrowserPageGoal } from './plainWebPage'

type Tab = { id: string; url: string; revision: number; userControls: boolean }

// First-turn fast path only. Conditions and prior instructions need to
// be interpreted by the model before any tool is chosen.
export function asksAboutPage(goal: BrowserPageGoal & { hasPriorContext?: boolean }) {
  const text = goal.text.trim()
  if (goal.hasPriorContext || !plainWebPage(goal) || !text || text.length > 450) return false
  if (/https?:\/\/|www\.|密码|验证码|口令|凭据|密钥|支付|付款|账号|账户|银行卡|token|secret|api\s*key|\b(?:passwords?|credentials?|account|payments?|captcha|passcodes?|pin|otp)\b/i.test(text)) return false
  if (!/当前(?:页|网页|表|列表|界面|记录|标签|窗口|清单)|这(?:个)?页|本页|这(?:个|张)(?:网页|界面|表格?|列表|清单)|网页上|\b(?:this|current)\s+(?:(?:web\s*)?page|table|list|tab)\b/i.test(text)) return false
  // Mentioning a tab or asking about the agent's abilities is not a
  // request to transmit its contents. Match direct questions and commands.
  const query = /^(?:请你?|麻烦你?)?(?:帮我)?(?:只|仅)?(?:查|读|看|统计|概括|总结|整理|列出|核对|告诉|提取|解释)/.test(text)
    || (/^(?:当前|这|本页|网页上)/.test(text) && /多少|几个|什么|哪[里天个些项行]|谁|何时/.test(text))
    || /^(?:please\s+)?(?:show|tell|locate|read|find|check|list|count|summari[sz]e|what|when|where|which|who|how many|how much)\b/i.test(text)
  if (!query) return false
  if (/不|(?:^|[^分])别|勿|无需|禁止|严禁|暂缓|先问|问我|等我|等一|确认|授权|同意|允许|许可|权限|批准|如果|如何|假[如设]|怎么|要是|之后|才能|前提/.test(text)) return false
  if (/本机|本地|保密|机密|脱敏|隐私|敏感|外传|外发|发送|传给|发给|分享[到给至]|联网|云端|上文|对话|聊天|记忆|截图|文件|根据历史|参考历史/.test(text)) return false
  if (/\b(?:don['’]t|not|never|without|avoid|if|until|before|after|permission|consent|approval|ask|wait|tools?|allowed|private|confidential|redact\w*|local\w*|offline|share|send|history|memory|conversation)\b/i.test(text)) return false
  if (/点击|填写|输入|提交|保存|删除|加入|注册|购买|下载|上传|订阅|修改|新建|发布|勾选|刷新|跳转|打开|转发|表单|自动|\b(?:click|submit|change|edit|save|fill|send|buy|download|upload|open|delete|sign up)\b/i.test(text)) return false
  try {
    const url = new URL(goal.url)
    if (url.username || url.password || /(?:^|[/?&#_.=-])(?:login|auth|sso|oauth2?|signin|passport|payment|captcha|password|(?:access|refresh|id)?token|api[_-]?key|session|secret|code)(?:[/?&#_.=-]|$)/i.test(decodeURIComponent(url.href))) return false
  } catch { return false }
  return true
}

// The regular, audited host tool is used so all control gates, cancellation,
// limits, redaction and verification apply. Never manufacture an observation ID.
export async function openingObservation(expected: { id: string; url: string }, active: () => Tab,
  read: (id: string) => Promise<Record<string, any>>) {
  const tab = { ...active() }
  const current = () => {
    const now = active()
    return !now.userControls && now.id === tab.id && now.url === tab.url && now.revision === tab.revision
  }
  if (!tab.id || tab.id !== expected.id || tab.url !== expected.url || tab.userControls) return
  const prior = cachedPageSnap(tab.id)
  if (prior && (prior.url !== tab.url || prior.sensitive || prior.captcha || prior.protectedSnapshot || prior.httpStatus)) return
  const page = await read(tab.id)
  if (!current() || !usablePage(page) || page.url !== tab.url || typeof page.snapshot !== 'string' || !page.snapshot.trim() ||
    typeof page.observation_id !== 'string' || !page.observation_id || page.observed_browser_id !== tab.id) return
  const snap = cachedPageSnap(tab.id)
  if (snap && (snap.url !== tab.url || snap.sensitive || snap.captcha || snap.protectedSnapshot || snap.httpStatus)) return
  const result = Object.fromEntries(['url', 'title', 'snapshotTruncated', 'framesCapped', 'observation_id',
    'observed_browser_id', 'observed_at', 'hint', 'hasGraphics'].filter(k => page[k] !== undefined).map(k => [k, page[k]]))
  // The model can request individual frame metadata on demand. Do not include
  // typed values or the host-only ref registry in the opening message.
  result.snapshot = withoutInputValues(page.snapshot)
  return { id: page.observation_id, name: 'browser_get_page', result: JSON.stringify(result), current }
}
