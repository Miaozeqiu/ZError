import { setCheckedByLocator } from '../../browser/engine/act'
import { ApprovalAbortedError } from '../core/run'
import { resolveRefLocator } from '../../browser/engine/refs'
import type { BrowserLocator } from '../../browser/engine/types'

type CheckItem = { ref?: string; selector?: string; nth?: number; frame?: string; checked: boolean; effect?: 'accept_terms' }
export const handleCheckTool = async (
  browserId: string,
  args: Record<string, any>,
  beforeItem: (item: CheckItem) => Promise<void | Record<string, unknown>> = async () => {},
) => {
  const items: CheckItem[] = args.items
  if (!Array.isArray(items) || !items.length || items.length > 40) return { ok: false, dispatched: false, error: 'items 需要包含 1～40 个复选框或单选框' }
  // 先验证整批参数及 ref，参数错误时不执行部分操作。
  const targets: Array<{ locator: BrowserLocator; checked: boolean }> = []
  for (const item of items) {
    if (!item || typeof item.checked !== 'boolean' || (!item.ref && !item.selector) || (item.nth != null && (!Number.isInteger(item.nth) || item.nth < 1))) {
      return { ok: false, dispatched: false, error: '每项需要 ref 或 selector、checked 布尔值；nth 从 1 开始' }
    }
    const locator = item.ref ? await resolveRefLocator(browserId, String(item.ref)) : { by: 'css' as const, value: String(item.selector), nth: item.nth, frame: item.frame }
    if (!locator) return { ok: false, dispatched: false, error: `控件 ref ${item.ref} 已失效，请重新读取页面` }
    targets.push({ locator, checked: item.checked })
  }
  const results: Array<Record<string, unknown>> = []
  // 控制器按整批回执保护可能已送达的操作。只接受逐项明确的未派发证据。
  const noneDispatched = () => results.every(item => item.dispatched === false && !item.clickDispatched && !item.resultUncertain)
  for (const [index, target] of targets.entries()) {
    try {
      const denied = await beforeItem(items[index])
      if (denied) {
        if (noneDispatched()) return { ...denied, results }
        // 拒绝后续控件不能抹掉前面的派发，保留用户取消登录的信号。
        results.push({ index: index + 1, ...denied })
        return { ok: false, results, error: denied.error, ...(denied.reason === 'agreement_declined' ? { reason: denied.reason } : {}) }
      }
      const result = await setCheckedByLocator(browserId, target.locator, target.checked)
      results.push({ index: index + 1, ...result })
      if (!result.ok) {
        if (noneDispatched()) return { ok: false, dispatched: false, results, error: `第 ${index + 1} 项未执行，本批未派发操作，请重新核对控件和页面定位` }
        return { ok: false, results, error: `第 ${index + 1} 项未确认成功，后续控件未操作；重新读取页面确认状态` }
      }
    } catch (error) {
      // Cancelling a later confirmation must not clear earlier changes in this batch.
      if (error instanceof ApprovalAbortedError && noneDispatched()) throw error
      results.push({ index: index + 1, ok: false, error: String(error) })
      return { ok: false, results, error: `第 ${index + 1} 项执行中断，后续控件未操作；请先确认当前状态` }
    }
  }
  return { ok: true, results, verified: 'checked_state', hint: '仅确认控件选中状态符合请求，不代表表单已保存、已提交或业务目标已完成；用于答题时也不证明答案正确。' }
}
