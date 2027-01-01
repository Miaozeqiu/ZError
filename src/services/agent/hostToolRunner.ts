import { takeToolImages } from '../model/toolImages'
import type { RunTextModelOptions } from '../model/runner'
import { validateToolCall } from './core/tools'
import { RunBudgetError } from './core/run'
import { isWebsiteHostCommand } from './websiteRuntime/protocol'

const object = (raw: string) => { try { return JSON.parse(raw) || {} } catch { return {} } }

export function createHostToolRunner(
  options: Pick<RunTextModelOptions, 'tools' | 'executeTool' | 'onEvent' | 'onTurnTranscript' | 'skipTool'> & {
    liveTools?: (name: string) => unknown[] | Promise<unknown[]>
  },
  turnId: string,
) {
  let sequence = 0
  return async (name: string, args: Record<string, unknown>, readTab?: string,
    auditRead?: (result: Record<string, unknown>) => Record<string, unknown>) => {
    const call = { id: `${turnId}-host-${++sequence}`, name, arguments: JSON.stringify(args),
      ...(readTab && name === 'browser_get_page' ? { hostReadTab: readTab } : {}) }
    const invalid = validateToolCall(await options.liveTools?.(name) ?? options.tools ?? [], call)
    const skipped = options.skipTool?.(call)
    if (skipped !== undefined) return object(skipped)
    if (invalid) return { ok: false, error: invalid }
    if (!options.executeTool) return { ok: false, error: '当前没有可执行的工具。' }
    // The executor still applies control, policy, durable action receipts and run audit.
    // Internal document/service data belongs to the package, not the model transcript or UI steps.
    if (isWebsiteHostCommand(name)) return object(await options.executeTool(call))
    options.onEvent?.({ type: 'tool_start', ...call })
    let result: string
    try {
      result = await options.executeTool(call)
    } catch (error) {
      // A follow-up read failure cannot turn a dispatched click into a
      // failure to click. Keep the observation barrier and close the audit step.
      if (!call.hostReadTab || error instanceof RunBudgetError || (error as Error)?.name === 'AbortError') throw error
      const message = '未能读取当前标签页，请核对页面状态，不重复点击。'
      const failure = { ok: false, requiresRefresh: true, error: message }
      options.onEvent?.({ type: 'tool_end', id: call.id, name, result: JSON.stringify(failure), error: message })
      return failure
    }
    const { text } = takeToolImages(result)
    // The UI step is persisted independently of the model transcript.
    const audit = call.hostReadTab && auditRead ? JSON.stringify(auditRead(object(text))) : text
    options.onEvent?.({ type: 'tool_end', id: call.id, name, result: audit })
    // Inline tab evidence is already present in the outer tool receipt.
    if (!call.hostReadTab) options.onTurnTranscript?.([
      { role: 'assistant', content: '', tool_calls: [{ id: call.id, type: 'function', function: { name, arguments: call.arguments } }] },
      { role: 'tool', tool_call_id: call.id, name, content: text },
    ])
    return object(result)
  }
}
