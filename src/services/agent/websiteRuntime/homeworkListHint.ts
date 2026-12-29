import type { ImportTaskStep } from '../../app/importTasks'
import { websitePrimaryHost } from '../websiteIdentity'
import { isWebsiteRuntimeToolName } from './protocol'

type Step = Pick<ImportTaskStep, 'id' | 'name' | 'status' | 'result'>
type Entry = { id: string; kind: string; title: string }
type Batch = { version: string; entries: Entry[]; read: Map<number, number>; opened?: number; listTab?: string }

// A hint for the current model turn only. Never use it to authorize a write,
// infer completion or carry observations across sessions and login changes.
export function homeworkListHint(steps: readonly Step[], url: string) {
  const host = websitePrimaryHost(url)
  if (!host) return ''
  let batch: Batch | undefined
  for (const step of steps.slice(-60)) {
    if (step.status !== 'done') { batch = undefined; continue }
    if (!isWebsiteRuntimeToolName(step.name)) {
      if (/^browser_(?:navigate|reload|click|click_text|type|go_back|go_forward|request_credentials)$/.test(step.name)) batch = undefined
      continue
    }
    let receipt
    try { receipt = JSON.parse(step.result || '') } catch { batch = undefined; continue }
    const data = receipt?.result
    const version = receipt?.repository?.sha256
    if (receipt?.ok !== true || !data || receipt.repository?.host !== host || !version ||
        receipt.authentication_only || receipt.denied || receipt.resultUncertain || receipt.truncated || receipt.snapshotStale ||
        data.loginRequired || data.status === 'login_required' || data.challenge || data.truncated || data.resultUncertain) {
      batch = undefined
      continue
    }
    const entries = data.items as Entry[] | undefined
    if (data.status === 'listed') {
      const previous: Batch | undefined = batch
      batch = undefined
      if (!receipt.observed || !Array.isArray(entries) || !entries.length || entries.length > 40 ||
          !entries.every(row => row?.kind === 'homework' && typeof row.id === 'string' && row.id &&
            typeof row.title === 'string' && row.title && row.title.length <= 320) ||
          new Set(entries.map(row => row.id)).size !== entries.length ||
          new Set(entries.map(row => row.title)).size !== entries.length) continue
      // Returning from a detail tab can cause a redundant list read. Keep
      // counts only if the complete ordered rows, tab and package still match.
      const listTab = data.all_read === true && data.total === entries.length && !data.has_next_page &&
        typeof receipt.observed_browser_id === 'string' ? receipt.observed_browser_id : undefined
      const same = previous && listTab && previous.listTab === listTab && previous.version === version &&
        receipt.read_only === true && JSON.stringify(previous.entries) === JSON.stringify(entries)
      batch = { version, entries, listTab, read: same ? previous.read : new Map() }
      continue
    }
    if (!batch || batch.version !== version) { batch = undefined; continue }
    if (data.status === 'opened') {
      const item = Array.isArray(entries) && entries.length === 1 ? entries[0] : undefined
      const index = item?.kind === 'homework'
        ? batch.entries.findIndex(row => row.id === item.id && row.title === item.title) : -1
      if (index < 0) batch = undefined
      else batch.opened = index
      continue
    }
    if (receipt.read_only !== true) { batch = undefined; continue }
    if (batch.opened === undefined || data.status !== 'questions' || !receipt.observed ||
        receipt.observation_id !== step.id || !receipt.observed_browser_id || data.noProgress ||
        !data.assignment_id || data.title !== batch.entries[batch.opened].title || data.next_offset !== -1 ||
        !Array.isArray(data.questions) || !data.questions.length || data.questions.length !== data.total ||
        !data.questions.every((q: { order?: number }, i: number) => q?.order === i + 1)) continue
    batch.read.set(batch.opened, data.questions.length)
  }
  if (!batch) return ''
  const count = batch.entries.length
  const read = [...batch.read].sort(([a], [b]) => a - b).map(([i, n]) => '第' + (i + 1) + '项' + n + '题').join('、')
  const total = [...batch.read.values()].reduce((sum, n) => sum + n, 0)
  const state = read ? '已完整读过' + read + '，合计' + total + '题。' : ''
  const action = batch.read.size === count
    ? '本批题面已读全。只需核对或给草稿时据此作答，不要再打开同一批。'
    : read ? '若目标还需看其他项，先切回来源列表再用对应条目 id，不能在当前作答页改标题读另一份。' : ''
  return '【本轮作业】最近一批共' + count + '项，仅代表该列表，不能据此概括整个账号。' +
    state + action + '已读不证明已答、已保存或已提交。'
}
