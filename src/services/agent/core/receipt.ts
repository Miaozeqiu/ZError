import { isWebsiteRuntimeToolName } from '../websiteRuntime/protocol'
import type { AccountAction, AccountGoal, AccountPage } from '../logoutObservation'

// 从原始回执中只提取控制字段。大段网页正文、图片和错误详情不进入任务判定。
type SiteResult = {
  status?: 'pending'
  complete?: boolean
  noProgress?: boolean
  pageLoadTimedOut?: boolean
  loading?: boolean
  loggedIn?: boolean
  loginRequired?: boolean
  challenge?: boolean
  workflowPending?: boolean
  watching?: boolean
  ok?: boolean
}
export type ToolReceipt = SiteResult & {
  dispatched?: boolean
  observed?: boolean
  read_only?: boolean
  navigation_only?: boolean
  authentication_only?: boolean
  document_list_only?: boolean
  observed_browser_id?: string
  observation_id?: string
  workflow_id?: string
  workflow_tool?: string
  observed_at?: number
  accountPage?: AccountPage
  accountGoal?: AccountGoal
  accountOrigin?: string
  accountAction?: AccountAction
  repository?: { id?: string; host?: string; revision?: string; sha256?: string }
  result?: SiteResult
  result_id?: string
  file_id?: string
  for_import?: boolean
  folderId?: number
  total?: number
  total_saved?: number
  updated?: number
  remaining?: number
  denied?: boolean
}
type Fields = Record<string, unknown>
const fields = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined

const flags = (value: Fields) => {
  const output: SiteResult = {}
  for (const key of ['ok', 'complete', 'noProgress', 'pageLoadTimedOut', 'loading', 'loggedIn', 'loginRequired', 'workflowPending', 'watching'] as const) {
    if (typeof value[key] === 'boolean') output[key] = value[key]
  }
  if (value.status === 'pending') output.status = 'pending'
  if (value.status === 'login_required') output.loginRequired = true
  if (value.challenge) output.challenge = true
  return output
}

export function toolReceipt(input: unknown): ToolReceipt {
  const value = fields(input)
  if (!value) return {}
  const receipt: ToolReceipt = flags(value)
  for (const key of ['observed', 'read_only', 'navigation_only', 'authentication_only', 'document_list_only', 'denied', 'for_import', 'dispatched'] as const) {
    if (typeof value[key] === 'boolean') receipt[key] = value[key]
  }
  for (const key of ['observed_browser_id', 'observation_id', 'workflow_id', 'result_id', 'file_id'] as const) {
    if (typeof value[key] === 'string') receipt[key] = value[key]
  }
  if (typeof value.workflow_tool === 'string' && isWebsiteRuntimeToolName(value.workflow_tool)) receipt.workflow_tool = value.workflow_tool
  if (value.accountPage === 'signed_in' || value.accountPage === 'signed_out' || value.accountPage === 'sign_in_entry') receipt.accountPage = value.accountPage
  if (value.accountGoal === 'logout' || value.accountGoal === 'login_then_logout') receipt.accountGoal = value.accountGoal
  if (typeof value.accountOrigin === 'string') receipt.accountOrigin = value.accountOrigin
  const action = fields(value.accountAction)
  if (action && (action.kind === 'logout' || action.kind === 'account_hover') && typeof action.origin === 'string' && typeof action.browserId === 'string') {
    receipt.accountAction = { kind: action.kind, origin: action.origin, browserId: action.browserId, ...(typeof action.locator === 'string' ? { locator: action.locator } : {}) }
  }
  for (const key of ['observed_at', 'folderId', 'total', 'total_saved', 'updated', 'remaining'] as const) {
    if (typeof value[key] === 'number') receipt[key] = value[key]
  }
  const repository = fields(value.repository)
  if (repository) {
    receipt.repository = {}
    for (const key of ['id', 'host', 'revision', 'sha256'] as const) {
      if (typeof repository[key] === 'string') receipt.repository[key] = repository[key]
    }
  }
  const result = fields(value.result)
  if (result) receipt.result = flags(result)
  return receipt
}

/** 只有宿主的恢复入口可以代原网站工具返回回执，不能采信仓库正文自称的来源。 */
export function receiptToolName(name: string, input: unknown): string | undefined {
  if (isWebsiteRuntimeToolName(name)) return name
  if (name !== 'browser_workflows') return
  const tool = fields(input)?.workflow_tool
  if (typeof tool === 'string' && isWebsiteRuntimeToolName(tool)) return tool
}

export function stepReceipt(step: { receipt?: ToolReceipt; result?: string }): ToolReceipt {
  if (step.receipt) return step.receipt
  // 兼容没有独立控制字段的旧会话。
  try { return toolReceipt(JSON.parse(step.result || '{}')) } catch { return {} }
}

/** 调用异常与业务未完成分开记。等待登录等正常中间态不消耗工具异常预算。 */
export function failedToolReceipt(name: string, value: unknown): boolean {
  const row = fields(value)
  if (!row) return false
  if (row.ok === false || row.denied === true || Boolean(row.error)) return true
  if (receiptToolName(name, row)) return fields(row.result)?.ok === false
  if (name !== 'save_questions') return false
  return row.complete === false || Number(row.remaining) > 0 || Number(row.total_saved) < Number(row.total)
}
