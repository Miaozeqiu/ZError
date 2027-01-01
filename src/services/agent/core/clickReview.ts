import { ACTION_SNAPSHOT_HINT, cachedPageSnap, clipSnapshot, type CachedPageSnap } from '../../browser/engine/pageSnap'
import { disclosureDocuments, linkDestinations, viewSwitches, type PageRef } from '../../browser/engine/refs'
import { freshObservation } from './run'

type Fields = Record<string, unknown>
export type BrowserReadScope = (id: string) => { url: string; revision: number }

export function newTextHint(lines: number[], hint: unknown) {
  const position = lines.slice(0, 8).join('、') + (lines.length > 8 ? ' 等' : '')
  const original = typeof hint === 'string' ? hint.replace(ACTION_SNAPSHOT_HINT, '').trim() : ''
  return [original, `新增正文在 snapshot 第 ${position} 行。查询只回答指定的对象和字段。只问当前值时不列旧值。信息齐全就直接回答，仅有缺项、冲突或正文明确失效时再核对。网页上的一般提示不增加查询任务。`].filter(Boolean).join(' ')
}

export function singleClickRef(args: Fields) {
  if (Object.keys(args).every(key => key === 'ref' || (key === 'effect' && args.effect === 'interact')
    || (key === 'button' && args.button === 'left') || (key === 'click_count' && args.click_count === 1))
    && typeof args.ref === 'string' && /^e\d+$/.test(args.ref)) return args.ref
}

const usable = (page: CachedPageSnap | null): page is CachedPageSnap => {
  if (!page || !/^https?:\/\//i.test(page.url) || !page.snapshot || page.busy || page.sensitive
    || page.captcha || page.protectedSnapshot || page.httpStatus === 403) return false
  return freshObservation(page.at)
}

const native = (ref: PageRef, expanded: boolean) => ref.role === 'button' && !ref.disabled && ref.expanded === expanded
  && ref.locator.by === 'css' && ref.locator.value && disclosureDocuments.has(ref)

// An anchor may also log out, enroll, vote or perform another action via GET.
// Only allow ordinary, direct same-origin document links for passive review.
function destinationOf(target: PageRef, before: CachedPageSnap) {
  const href = linkDestinations.get(target)
  if (!href || target.disabled || target.role !== 'link' || target.opensTab || target.framePath || target.locator.framePath
    || !before.navigationStamp || href.split('#')[0] === before.url.split('#')[0]) return
  try {
    const to = new URL(href)
    if (to.origin !== new URL(before.url).origin || to.username || to.password || !/^https?:$/.test(to.protocol)) return
    const action = /退出|登[录出]|注销|注册|报名|加入|订阅|退课|选课|预约|支付|购买|同意|确认|投票|提交|交卷|保存|删除|发布|下载|上传|(?:^|[^a-z])(?:log[-_ ]?(?:in|out)|sign[-_ ]?(?:in|out|up)|register|enroll|join|subscribe|unsubscribe|book|reserve|checkout|pay|confirm|vote|submit|save|delete|remove|publish|download|upload)(?![a-z])/i
    if (!action.test(target.name) && !action.test(decodeURIComponent(to.pathname + to.search + to.hash))) return to.href
  } catch { return }
}

// A view switch is evidence only for text revealed under a new matching
// heading. A changed page, toggle, action label or progress message alone
// does not establish that we read the requested panel.
const viewName = /公示|公告|通知|名单|详情|资料|信息|明细|记录|目录|安排|列表|清单|说明|进度|概览|课表|日程|统计|报告|结果|(?:^|\s)(?:notices?|announcements?|details|overview|reports?|schedule|results|summary|records?)$/i
const actionLabel = /提交|保存|发布|支付|转账|购买|下单|确认|同意|删除|清空|修改|编辑|新增|创建|导入|导出|申请|打卡|签到|参加|加入|报名|退出|登录|注销|预约|投票|发送|领取|上传|下载|订阅|开始|完成|(?:^|\W)(?:sign|log|pay|book|save|cancel|submit|send|delete|confirm|post|update|register|subscribe|download|upload|edit|add|join|vote)\b/i

function viewButton(page: CachedPageSnap, name: string) {
  const matches = page.refs.filter(r => !r.framePath && r.name === name && (r.role === 'button' || r.role === 'tab'))
  return matches.length === 1 && !matches[0].disabled && viewSwitches.get(matches[0])
}

// This is evidence for a read-only review, never permission to click,
// verification of a pending write or proof of a site workflow.
export function captureReviewClick(browserId: string, args: Fields, scope?: BrowserReadScope) {
  const ref = singleClickRef(args)
  const before = cachedPageSnap(browserId)
  if (!ref || !browserId || !usable(before)) return
  const target = before.refs.find(entry => entry.id === ref)
  if (!target) return
  const start = scope?.(browserId)
  const destination = destinationOf(target, before)
  const view = start?.url === before.url && viewSwitches.has(target) && !target.framePath &&
    !actionLabel.test(target.name) && (target.role === 'tab' || viewName.test(target.name)) &&
    !before.refs.some(r => !r.framePath && r.role === 'heading' && r.name === target.name) &&
    viewButton(before, target.name)
  if (destination ? start?.url !== before.url : !view && !native(target, false)) return
  const origin = disclosureDocuments.get(target)?.origin
  return (call: string, result: Fields) => {
    const page = cachedPageSnap(browserId)
    const current = scope?.(browserId)
    if (!usable(page) || page === before || page.at < before.at || page.url !== result.url
      || current?.revision !== start?.revision || result.ok !== true || result.tabChanged || result.requiresRefresh
      || result.busy || result.loading || result.empty || result.snapshotError || result.snapshotStale || result.pageLoadTimedOut
      || result.resultUncertain || result.denied || result.error || result.dispatched === false || !result.snapshot
      || result.challenge || result.loginRequired || result.httpStatus === 403 || result.snapshot !== clipSnapshot(page.snapshot).text) return
    // Point to new text in the exact snapshot the model receives. Do not
    // copy untrusted page text into control instructions or infer an answer.
    const previous = new Set(before.snapshot.split('\n'))
    const lines: number[] = []
    if (!result.snapshotTruncated) {
      String(result.snapshot).split('\n').forEach((line, index) => {
        if (destination && !line.startsWith('-')) return
        if (/^\s*- (text|item|row) /.test(line) && !previous.has(line)) lines.push(index + 1)
      })
    }
    if (destination) {
      if (result.navigated !== true || page.url !== destination || current?.url !== destination
        || !page.navigationStamp || !before.navigationStamp || page.navigationStamp <= before.navigationStamp) return
      return { lines, linkNavigation: { call, ref, browserId, at: page.at, revealed: lines.length > 0 } }
    }
    if (result.navigated || page.url !== before.url) return
    if (view) {
      const button = viewButton(page, target.name)
      if (!button || button.path !== view.path || button.origin !== view.origin || current?.url !== page.url ||
        result.snapshotTruncated || (Array.isArray(result.pendingOperations) && result.pendingOperations.length) ||
        page.textTruncated || before.textTruncated) return
      const headings = page.refs.filter(r => !r.framePath && r.role === 'heading' && r.name === target.name)
      if (headings.length !== 1) return
      const rows = page.snapshot.split('\n')
      const heading = rows.findIndex(line => line.startsWith('- heading ') && line.endsWith('[ref=' + headings[0].id + ']'))
      const first = heading + 2
      if (heading < 0 || !lines.includes(first) || !rows[heading + 1].startsWith('- ') ||
        /加载中|请稍[候等]|正在查询|loading|操作成功|提交成功|已保存|已发送|失败|重试|无权限/i.test(rows[heading + 1])) return
      return { lines: [first], panelView: { call, ref, browserId, at: page.at, revealed: true } }
    }
    const opened = page.refs.find(entry => native(entry, true) && entry.name === target.name
      && entry.framePath === target.framePath && entry.locator.framePath === target.locator.framePath
      && entry.locator.value === target.locator.value)
    const document = opened && disclosureDocuments.get(opened)
    if (!document || document.origin !== origin) return
    if (!document.hasBody) lines.length = 0
    return { lines, disclosure: { call, ref, browserId, at: page.at, revealed: lines.length > 0 } }
  }
}
