import { estimateContextTokens, estimateTextTokens } from './contextBudget'

export const PAGE_TOOLS = new Set(['browser_get_page', 'browser_click', 'browser_click_text', 'browser_hover', 'browser_type',
  'browser_reload', 'browser_find', 'browser_navigate', 'browser_open_course', 'browser_open_homework',
  'browser_select_option', 'browser_scroll', 'browser_drag', 'browser_upload', 'browser_select_tab'])

export const deadlineLabel = /截止|到期|最迟提交|提交期限|\b(?:deadline|due(?:\s+date)?)\b(?!\s+to\b)/i

type Excerpt = { text: string; rank: number }

export const usablePage = (data: any) => Boolean(data && data.ok !== false && !data.error && !data.denied &&
  !(data.httpStatus >= 400) && !data.protectedSnapshot && !data.sensitive && !data.captcha && !data.challenge &&
  !data.snapshotStale && !data.empty && !data.snapshotError && !data.requiresRefresh && !data.tabChanged &&
  !data.loginRequired && !data.busy && !data.loading && !data.pageLoadTimedOut && !data.resultUncertain &&
  !data.pendingOperations?.length)

// Only a host-bound read of the selected tab may supply text after a switch.
// Never fall back to the previous tab's snapshot.
export function selectedObservation(data: any) {
  const target = data?.tabChanged ? data.popupNavigation?.to : data?.browser_id
  if (target && data.ok === true && !data.denied && !data.error && !data.resultUncertain &&
    data.selectedPage?.observed_browser_id === target && data.selectedPage.observation_id) return data.selectedPage
  return data
}

// Never promote page text to host instructions. These are verbatim excerpts from
// the visible snapshot, not locator data, input values, tool arguments or frames.
export function pageExcerpts(data: any): Excerpt[] {
  data = selectedObservation(data)
  if (!usablePage(data)) return []
  const lines = new Map<string, number>()
  const read = (value: unknown, hit = false) => {
    if (typeof value !== 'string') return
    for (const raw of value.split('\n')) {
      if (raw.length > 800 || /^\s*(?:#|省略了 \d+|部分正文已省略|-\s*(?:\/?region|textbox|searchbox|combobox|spinbutton|password|iframe|option|input)\b)/i.test(raw)) continue
      const label = raw.trim().replace(/\s*\[ref=[^\]]+\].*$/, '')
      const item = label.match(/^-\s+(\w+)\s+"(.*)"$/)
      let text = (item ? item[2] : label).trim()
      if (item && /^(?:button|link)$/.test(item[1]) && raw.includes(' context=')) {
        const extra = /\[ref=e\d+\].*? context=("(?:[^"\\]|\\.)*")/.exec(raw)
        if (extra) {
          try {
            const context = JSON.parse(extra[1])
            if (deadlineLabel.test(context)) text = context.startsWith(text) ? context : text + ' ' + context
          } catch { /* Keep only the control label. */ }
        }
      }
      if (!text || text.length > 280 || /https?:\/\/|data:|@|\b(?:value|ref|locator|password|token|api[_ -]?key)\s*[:=]|密码|验证码|口令|密钥|[\u0000-\u001f]/i.test(text)) continue
      // A numbered outline often consists entirely of disclosure buttons.
      // Carry its titles in document order without keeping old controls.
      const disclosure = item?.[1] === 'button' && /\[expanded=(?:true|false)\]/.test(raw)
      const rank = deadlineLabel.test(text) || /\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}/.test(text) ? 0
        : disclosure || hit || /^(?:heading|row|item|status|listitem|treeitem)$/.test(item?.[1] || '') ? 1
        : /[:：|]|\d+[%％元件条分]|已完成|未完成/.test(text) || item?.[1] === 'text' ? 2 : -1
      if (rank >= 0 && (lines.get(text) ?? Infinity) > rank) lines.set(text, rank)
    }
  }
  read(data.snapshot)
  read(data.lastMatch?.text, true)
  for (const list of [data.hits, data.domHits]) {
    if (!Array.isArray(list)) continue
    for (const hit of list) {
      read(hit?.text, true)
      read(hit?.context)
    }
  }
  return Array.from(lines, ([text, rank]) => ({ text, rank }))
}

const stripHandles = (text: string) => text.split('\n').map(line => line
  .replace(/ \[ref=e\d+\](?: value="(?:[^"\\]|\\.)*")?/, '')
  .replace(/ \[region=s[a-z0-9]+\].*$/, '')
  .replace(/ \[(?:单选|多选)(?: browser_select_option)?\] options=\[.*\](?: \[选项有省略\])?/, '')
).join('\n')

function retireHit(hit: any) {
  if (!hit || typeof hit !== 'object') return hit
  const copy = { ...hit }
  delete copy.ref
  for (const key of ['text', 'context']) if (typeof hit[key] === 'string') copy[key] = stripHandles(hit[key])
  return copy
}

// Context sent to the model is a projection, not the original tool log.
// Older replies retain visible facts and operation receipts, but their
// handles may now point at completely different controls. Only retire
// handles when a more recent usable view has actually been delivered.
export function retirePageHandles(messages: any[]) {
  let newer = false
  for (let index = messages.length - 1; index >= 0; index--) {
    const item = messages[index]
    if (item.role === 'user' && !item.__agentContinuation && !item.__agentToolImage) break
    if (item.role !== 'tool' || !PAGE_TOOLS.has(item.name) || !item.tool_call_id) continue
    let data
    try { data = JSON.parse(item.content) } catch { continue }
    const page = selectedObservation(data)
    if (!usablePage(page)) continue
    const hasSnapshot = typeof page.snapshot === 'string' && !!page.snapshot.trim()
    const hasHits = item.name === 'browser_find' && Array.isArray(page.hits)
    if (newer && (hasHits || (hasSnapshot && /\[(?:ref=e\d+|region=s[a-z0-9]+)\]/.test(page.snapshot)))) {
      const old = { ...page }
      if (hasSnapshot) {
        // Keep each historical row (including duplicates) in document order.
        old.previousSnapshot = stripHandles(page.snapshot)
        delete old.snapshot
      }
      if (hasHits) {
        old.hits = page.hits.map(retireHit)
        if (old.lastMatch) old.lastMatch = retireHit(old.lastMatch)
      }
      if (!old.error && !old.recovery && !old.resultUncertain && !old.pendingOperations?.length &&
        typeof old.hint === 'string' && /(?:snapshot|当前 ref|最新 ref)/.test(old.hint)) delete old.hint
      const content = JSON.stringify(page === data ? old : { ...data, selectedPage: old })
      if (content.length <= item.content.length) messages[index] = { ...item, content }
    }
    if (hasSnapshot) newer = true
  }
  return messages
}

// An already clipped, repetitive static table is a preview, not a complete
// inventory. Keep headers, a sample and all interactive rows. browser_find
// can search beyond this view without putting thousands of cells in context.
export function tablePreview(page: any) {
  if (!usablePage(page) || typeof page.snapshot !== 'string' || page.snapshot.length < 4800 ||
    !page.snapshot.includes('部分正文已省略') || page.snapshot.includes('[frame=') ||
    page.snapshot.includes('[region=') || deadlineLabel.test(page.snapshot)) return
  const lines: string[] = page.snapshot.split('\n')
  const ordinary = lines.filter(line => /^- row "/.test(line) && !line.includes('[ref='))
  if (ordinary.length < 45 || ordinary.length / lines.length < 0.8) return
  let row = 0, gap = 0
  const preview: string[] = []
  for (const line of lines) {
    if (/^- row "/.test(line) && !line.includes('[ref=') && ++row > 14 && row <= ordinary.length - 3) {
      gap++
      continue
    }
    if (gap) preview.push('省略了 ' + gap + ' 行，用 browser_find 查')
    gap = 0
    preview.push(line)
  }
  page.snapshot = preview.join('\n')
  page.snapshotTruncated = true
  page.hint = ['长表只展示部分行。用 browser_find 查具体编号，不要根据预览计数或报缺失。', page.hint].filter(Boolean).join(' ')
}

// Add whole lines to their own tool receipts only after normal projection.
// Never displace recent controls, add a message, or spend more than the spare
// budget. Duplicates in a newer observation of the same page cost nothing.
export function retainPageExcerpts(messages: any[], pages: number[], projected: any[], spare: number) {
  spare = Math.min(2400, spare)
  let remaining = spare
  if (remaining < 64) return projected
  const seen = new Set<string>()
  const candidates: { index: number; receipt: any; lines: Excerpt[]; kept: Set<string> }[] = []
  for (const index of pages.slice(-24).reverse()) {
    const row = messages[index]
    if (!row.tool_call_id) continue
    let data, receipt
    try {
      data = JSON.parse(row.content)
      receipt = JSON.parse(projected[index].content)
    } catch { continue }
    if (!data || !receipt || receipt.snapshot_same_as) continue
    const page = JSON.stringify([data.url || row.tool_call_id, data.observed_browser_id, data.frameId, data.loaderId])
    const available = (source: any) => pageExcerpts(source).filter(({ text }) => {
      const key = page + '\n' + text
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    available(receipt)
    if (receipt.history_ref !== row.tool_call_id) continue
    const lines = available(data)
    if (lines.length) candidates.push({ index, receipt, lines, kept: new Set() })
  }
  for (const rank of [0, 1, 2]) {
    for (const group of candidates) {
      for (const line of group.lines) {
        if (line.rank !== rank) continue
        const cost = estimateTextTokens(JSON.stringify(line.text)) + 3 + (group.kept.size ? 0 : 50)
        if (cost > remaining) continue
        remaining -= cost
        group.kept.add(line.text)
      }
    }
  }
  let explain = true
  for (const { index, receipt, lines, kept } of candidates) {
    if (!kept.size) continue
    const content = JSON.stringify({ ...receipt, history_lines: lines.filter(line => kept.has(line.text)).map(line => line.text),
      history: explain
        ? 'history_lines 是本轮网页摘录，仅供核对。区分页面来源，证据足够就不必返回旧页。标题和日期按原文对应，不推算。缺项用 read_conversation_history(tool_call_id=history_ref)。定位用最新快照。'
        : '本轮原文摘录，仅供核对。定位控件用最新快照。' })
    const extra = estimateContextTokens(content) - estimateContextTokens(projected[index].content)
    if (extra > spare) continue
    spare -= extra
    explain = false
    projected[index] = { ...projected[index], content }
  }
  return projected
}
