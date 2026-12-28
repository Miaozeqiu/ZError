import { withoutInputValues } from '../../browser/engine/pageSnap'
import { OPERATION_EVIDENCE_TTL_MS, type RunCheckpoint } from './run'

// Only used for a lost write receipt. The observation ID alone says when a
// page was read, not whether the model's quote occurred on that page.
const normalize = (text: string) => text.normalize('NFKC')
  .replace(/["“”「」『』]/g, '').replace(/[ \t]+/g, ' ').replace(/ ?: ?/g, ':').trim()
const action = /^(?:保存|确认|提交|重试|发送|取消|send|save|submit|retry|cancel|true|false|null|ok)$/i
const pending = /(?:正在|等待)(?:保存|提交|处理|发送)|(?:保存|提交|处理|发送)中|(?:状态|结果)(?:不明|未知)|请稍(?:候|等)|\b(?:pending|saving|submitting|processing|in progress|unknown)\b/i
const ambiguous = /如果|假如|(?:请|需)确认是否|是否已|可能已|若(?:已|未|提交|保存)|待核实|无法确认|超时|断开|网络(?:异常|错误|中断|失败)|\b(?:if|whether|may have|timeout|timed out|connection (?:lost|failed)|network (?:error|failure))\b/i
const negative = /(?:尚未|还未|未能|没有|未)(?:成功)?(?:保存|完成|提交|发送|支付|发布|修改|更新|加入|登录|上传)|(?:操作|保存|提交|发送|支付|发布|更新|加入|登录|上传)(?:失败|(?:操作|请求)?已取消)|\b(?:unsent|unsaved|unsubmitted|failed|not[ _-](?:yet[ _-])?(?:saved|submitted|sent|completed|paid|published|uploaded)|(?:saved|submitted|sent|completed|paid|published|uploaded):false)\b/gi
const positive = /(?:已(?:经)?|成功)(?:保存|完成|提交|发送|支付|发布|修改|更新|加入|登录|上传)|(?:操作|保存|提交|发送|支付|发布|更新|取消|加入|登录|上传)成功|\b(?:saved|submitted|sent|completed|paid|published|uploaded|signed in|logged in)\b|(?:^|\s)enregistrée?(?:$|[.!\s])/i
const receiptId = /(?:回执(?:号)?|流水号|编号|\breceipt(?: number| id)?)[: #]*[a-z0-9][a-z0-9./_-]{2,}/i

// Read the full row as well as the excerpt: a conditional instruction or a
// disconnected client is not a server confirmation, even if it says "saved".
function contradicts(text: string, completed: boolean) {
  // A bare cancellation can mean a successful cancellation or an aborted
  // request. It must not release a write for a second attempt.
  if (pending.test(text) || ambiguous.test(text) || /^(?:已取消|cancelled|canceled)(?:$|[,.|;])/i.test(text)) return true
  const rest = text.replace(negative, '')
  return completed ? rest !== text : positive.test(rest)
}

function includesQuote(lines: string[], quote: string, completed: boolean) {
  let found = false
  for (const line of lines) {
    for (let at = line.indexOf(quote); at !== -1; at = line.indexOf(quote, at + 1)) {
      const end = at + quote.length
      // Don't cut a receipt number, including delimited IDs such as ABC-04.
      if ((/^\w/.test(quote) && /\w[./-]?$/.test(line.slice(Math.max(0, at - 2), at))) ||
          (/\w$/.test(quote) && /^[./-]?\w/.test(line.slice(end, end + 2)))) continue
      // A model can cite only an order number and omit "not submitted"
      // from that row. Also reject a quote shared by contradictory rows.
      if (contradicts(line, completed)) return false
      found = true
      break
    }
  }
  return found
}

// Keep distinct records separate. Do not treat controls, synthetic ref IDs
// or the user's own input as evidence of a successful write.
function receiptLines(name: string, result: Record<string, any>) {
  if (name === 'browser_screenshot') return []
  if (name === 'browser_get_page') {
    return withoutInputValues(result.snapshot).split('\n')
      .filter(line => !/^\s*-\s+(?:button|textbox|searchbox|combobox|spinbutton|option|checkbox|radio|menuitem|tab|link)\b/i.test(line))
      .map(line => normalize(line.replace(/^\s*-\s+(?:status|text|heading|generic|row|item|link|cell|alert|paragraph|listitem)\s+(?=")/i, '').replace(/\[ref=e\d+\]/g, '')))
  }
  // Only business data, not the host hint or invocation metadata.
  return JSON.stringify(result.result ?? '').split(/(?<=\}),(?=\{)/).map(normalize)
}

export function operationEvidence(name: string, result: Record<string, any>) {
  const visual = name === 'browser_screenshot'
  const source = receiptLines(name, result)
  return (evidence: unknown, outcome: string) => {
    if (typeof evidence !== 'string' || evidence.length > 600) return false
    const claim = normalize(evidence).replace(/[.。！!]+$/, '').trim()
    const completed = outcome === 'completed'
    if (!claim || contradicts(claim, completed)) return false
    // The outcome releases the write barrier. A matching heading, user name,
    // record ID or empty list cannot on its own prove that a write failed.
    if (!completed && claim.replace(negative, '') === claim) return false
    // A screenshot has no machine-readable text. The model must describe
    // the visible result and still pass the original tab, age and ID checks.
    if (visual) return claim.length >= 3 && !action.test(claim)
    const excerpt = claim.replace(/^(?:(?:页面|网页|回执)(?:中)?(?:显示|写着|提示)|(?:the )?page shows |still )[: ]*/i, '')
    return [claim, excerpt].some(quote => quote.length >= 2 && /[\p{L}\p{N}]/u.test(quote) &&
      !action.test(quote) && (!completed || positive.test(quote) || receiptId.test(quote)) &&
      includesQuote(source, quote, completed))
  }
}

type Observation = NonNullable<RunCheckpoint['observation']>
export type OperationDocument = { url: string; started: number }

// A CLI read and its verification use separate controllers. Keep only the
// latest matcher for the live session. Never serialize page text or URLs.
export class LiveOperationProof {
  #entry?: { seen: Observation; scope?: string; document?: OperationDocument; matches: ReturnType<typeof operationEvidence> }
  #expiry?: ReturnType<typeof setTimeout>

  clear() {
    if (this.#expiry !== undefined) clearTimeout(this.#expiry)
    this.#expiry = undefined
    this.#entry = undefined
  }

  remember(seen: Observation, scope: string | undefined, name: string, result: Record<string, any>, document?: OperationDocument) {
    this.clear()
    this.#entry = { seen: { ...seen }, scope, document, matches: operationEvidence(name, result) }
    this.#expiry = setTimeout(() => this.clear(), OPERATION_EVIDENCE_TTL_MS)
  }

  get(observation?: Observation) {
    const entry = this.#entry
    const seen = entry?.seen
    if (seen && observation && observation.id === seen.id && observation.at === seen.at &&
      observation.browserId === seen.browserId && observation.sequence === seen.sequence) return entry
  }
}
