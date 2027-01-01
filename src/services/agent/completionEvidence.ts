/** Common to explicit finish, a proposed answer and replay of a finish receipt.
 * This is a pure verdict. Admission, approvals and pending writes stay in the controller. */
export interface CompletionEvidence {
  unresolved?: 'incomplete' | 'blocked'
  agreementDeclined?: boolean
  logoutError?: string
  accessDenied?: boolean
  accessRead?: string
  invalidCitation?: boolean
  parseFailed?: boolean
  packagePending?: boolean
  progressRead?: string
  signedOutRead?: string
  reportOnly?: boolean
  reviewRequested?: boolean
  reviewObservationId?: string
  unattestedPopupRead?: boolean
  unattestedClickRead?: boolean
  playing?: boolean
  watching?: boolean
  planTotal?: number
  planComplete?: boolean
}

export function completionIssue(evidence: CompletionEvidence) {
  const blocked = (error: string) => ({ outcome: 'blocked' as const, error })
  const incomplete = (error: string) => ({ outcome: 'incomplete' as const, error })
  if (evidence.agreementDeclined) return blocked('用户已拒绝协议，不能继续或报告完成。')
  if (evidence.accessDenied && !(evidence.reportOnly && evidence.accessRead)) {
    return blocked('目标页返回 HTTP 403，未取得受限内容。用 browser_finish(status=blocked) 报告阻塞。仅查询访问状态时，可用最新只读页面回执和 report_only=true。')
  }
  if (evidence.invalidCitation) return incomplete('引用的观察不属于本轮当前页面，或已有后续操作。请核对最新页面回执。')
  if (evidence.logoutError) return incomplete(evidence.logoutError)
  if (evidence.unresolved === 'incomplete') return incomplete('题目尚未全部保存。先核对解析和保存回执，只处理未入库的题目。')
  if (evidence.unresolved === 'blocked' && !(evidence.reportOnly && evidence.signedOutRead)) return blocked('登录尚未确认。仅查询登录状态且有最新只读观察时可用 report_only=true。pending 时用 browser_get_page 核对当前标签，不重复提交。明确拒绝或验证要求按网站提示处理。')
  if (evidence.parseFailed) return incomplete('文件解析尚未成功，请检查失败原因。')
  if (evidence.playing || evidence.watching) return incomplete('视频监控仍在运行，请继续核对任务或使用 watching。')
  if ((evidence.planTotal || 0) > 0 && !evidence.planComplete) return incomplete('当前课程计划仍有未完成条目，请核对计划范围。')
  if (evidence.packagePending && !(evidence.progressRead && evidence.reportOnly)) {
    return incomplete('网站工作流仍有待处理步骤，请使用当前仓库工具继续核对，或说明具体阻塞。')
  }
  if (evidence.reviewRequested && !evidence.reviewObservationId) {
    if (evidence.unattestedPopupRead || evidence.unattestedClickRead) {
      const reason = evidence.unattestedPopupRead ? '已读取新标签，但无法确认之前的点击仅触发了页面跳转。'
        : '已读取当前页面，但无法核实之前点击的影响，重新读页也无法证明该操作只读。'
      return incomplete(reason + '不要重复点击或反复读取。请报告已核实的内容和限制，用 browser_finish(status=blocked) 收尾。')
    }
    return incomplete('只读复核还缺少当前标签的新页面证据，请读取页面或仓库只读工具后反馈。')
  }
}
