import { failedToolReceipt, stepReceipt, type ToolReceipt } from './core/receipt'
import type { CompletionStep } from './taskCompletion'

export const fileTool = (name: string) => name === 'get_file_info' || name === 'read_range' || name === 'run_file_script'
type PendingImport = Pick<ToolReceipt, 'result_id' | 'file_id' | 'folderId' | 'total' | 'total_saved' | 'remaining'>

// 用户可能只是预览题目或保存模板。只有经过宿主核对的导入来源和实际保存尝试才创建写入待办。
export function importEvidence(steps: readonly CompletionStep[]) {
  const files = new Set<string>()
  const saved = new Set<string>()
  const saves = new Map<string, PendingImport>()
  let rejectedSave = false
  const failedParses = new Set<string>()
  for (const step of steps) {
    if (fileTool(step.name)) {
      const { file_id, for_import } = stepReceipt(step)
      if (file_id && for_import && !saved.has(file_id)) files.add(file_id)
      if (step.name === 'run_file_script') {
        const source = file_id || argument(step, 'file_id') || (files.size === 1 && !saved.size ? [...files][0] : '')
        if (step.status === 'failed') failedParses.add(source)
        if (step.status === 'done') failedParses.delete(source)
      }
      continue
    }
    if (step.name !== 'save_questions') continue
    const receipt = stepReceipt(step)
    const { result_id, file_id, folderId, total, total_saved, remaining } = receipt
    // 老会话可能只保存了 complete 和 remaining。中断后的迟到回执必须有完整数量。
    const counts = typeof total === 'number' && Number.isSafeInteger(total) && total > 0 && total === total_saved && remaining === 0
    const legacy = total == null && remaining === 0 && step.status === 'done'
      && (total_saved == null || (Number.isSafeInteger(total_saved) && total_saved > 0))
    const requested = argument(step, 'result_id')
    const source = argument(step, 'file_id')
    // 宿主明确拒绝且没有写入时，错误参数不是可续传的批次。已有检查点仍必须逐个核对。
    if (receipt.dispatched === false && receipt.ok === false && !receipt.denied && !result_id
      && total_saved == null && remaining == null && total == null) {
      rejectedSave = true
      continue
    }
    const priorFile = result_id && saves.get(result_id)?.file_id
    const committed = result_id && receipt.dispatched !== false && (!requested || requested === result_id)
      && (!source || source === file_id) && (!priorFile || priorFile === file_id)
      && receipt.complete === true && (counts || legacy) && !failedToolReceipt(step.name, receipt)
    if (committed) {
      rejectedSave = false
      failedParses.delete(file_id || '')
      saves.delete(result_id)
      if (file_id) {
        files.delete(file_id)
        saved.add(file_id)
      }
      continue
    }
    // 未执行的请求不能覆盖真实批次，修正参数后允许再次尝试。
    if (requested && requested !== result_id) {
      if (!saves.has(requested)) saves.set(requested, {})
    } else if (result_id && (!priorFile || priorFile === file_id)) saves.set(result_id, { result_id, file_id, folderId, total, total_saved, remaining })
    else if (priorFile) continue
    else if (total_saved || remaining) saves.set(step.id, {})
    else rejectedSave = true
  }
  return { files, saves, parseFailed: failedParses.size > 0, missingSave: rejectedSave || files.size > 0 }
}

function argument(step: CompletionStep, key: string): string | undefined {
  if (!step.arguments) return
  try {
    const value = JSON.parse(step.arguments)?.[key]
    if (typeof value === 'string') return value
  } catch { /* 参数无效时不能用作成功证据 */ }
}
