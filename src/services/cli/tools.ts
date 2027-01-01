import { cliAttachment, grantAttachments } from '../agent/attachmentGrants'
import { cliToolCatalog } from './catalog'
import { watch } from 'vue'
import { createRunController } from '../agent/core/controller'
import { browserMutation } from '../agent/core/browserEffects'
import { LiveOperationProof } from '../agent/core/operationEvidence'
import { readOperationDocument } from '../agent/operationDocument'
import { browserControlRevision } from '../browser/control'
import type { AgentChatSession } from '../agent/chatTypes'
import { cliRunCheckpoint } from './run'
import { validateToolCall } from '../agent/core/tools'
import { executeChatTool } from '../agent/executeChatTool'
import { createHostToolRunner } from '../agent/hostToolRunner'
import { createBrowserControlGate } from '../agent/browserControlGate'
import { capturePopupNavigation } from '../agent/websiteRuntime/popupReturn'
import { isWebsiteHostCommand, isWebsiteRuntimeToolName } from '../agent/websiteRuntime/protocol'
import { hostCommandCatalog } from '../agent/websiteRuntime/hostTools'
import { ensureAgentBrowser, bindChatBrowser, browserIdsForChat, retainCliBrowser } from '../agent/agentBrowser'
import { listAppBrowsers, peekAppBrowserUrl } from '../browser/appBrowser'
import { pendingAgentApproval } from '../agent/agentApproval'
import { createChatToolContext } from '../agent/chatToolContextFactory'
import * as store from '../agent/chatStore'
import { redactNative } from '../security/secureStore'
import { validateCliToolScope, type CliContext, type CliParams } from './contracts'
import { sessionBusy } from './tasks'
import { requiredText } from './values'
import { describeActivity } from '../agent/activity'
import { cliToolTitle } from '../agent/chatTitle'
import { redactObject } from '../security/secretRedaction'

// A restored conversation with the same ID must take a new observation.
const cliProofs = new WeakMap<AgentChatSession, LiveOperationProof>()
const pageReads = new Set(['document.list', 'document.query', 'document.frames', 'document.value', 'document.compare', 'media.read', 'browser.wait'])
async function canDeferCliCheckpoint(call: { name: string; arguments: string }, browserId: string, hasFile: boolean) {
  if (!browserId || !listAppBrowsers().some(tab => tab.id === browserId)) return false
  // The controller persists this same message with a pending operation and
  // awaits its acknowledgement before dispatch. No empty preamble is needed.
  if (!hasFile && browserMutation(call.name)) return true
  if (call.name === 'browser_get_page') return true
  if (call.name === 'browser_workflows') return JSON.parse(call.arguments).action === 'list'
  if (!isWebsiteRuntimeToolName(call.name)) return false
  const { installedWebsiteRuntimeTool } = await import('../agent/websiteRepository')
  const tool = installedWebsiteRuntimeTool(call.name)?.tool
  return Boolean(tool?.commands.length && tool.commands.every(command => pageReads.has(command)))
}

export async function startCliTool(p: CliParams<'tools.run'>, context: CliContext) {
  await store.chatStoreReady
  validateCliToolScope(p)
  const attachment = p.file !== undefined ? cliAttachment(p.file) : undefined
  if (isWebsiteHostCommand(p.name)) throw new Error('网站内部宿主命令只能由已授权的网站编译包调用')
  const existing = p.sessionId !== undefined ? store.liveSession(requiredText(p.sessionId, 'sessionId')) : undefined
  if (p.sessionId !== undefined && !existing) throw new Error('对话不存在')
  if (existing && (store.chatAborts.has(existing.id) || existing.messages.some(message => message.status === 'streaming'))) throw new Error('对话正在运行')
  const url = existing?.browserId ? peekAppBrowserUrl(existing.browserId) : ''
  const call = { id: crypto.randomUUID(), name: p.name, arguments: JSON.stringify(p.args) }
  const invalid = validateToolCall(await cliToolCatalog(url), call)
  if (invalid) throw new Error(invalid)
  const safeArgs = await redactNative(redactObject(p.args))
  await context.assertActive()
  if (existing && store.liveSession(existing.id) !== existing) throw new Error('对话已删除，未启动任务')
  if (existing && (sessionBusy(existing) || store.chatAborts.has(existing.id))) throw new Error('对话正在运行')
  const session = existing || store.createChat({ title: cliToolTitle(p.name, safeArgs), activate: false })
  const previous = [...session.messages].reverse().find(message => message.role === 'assistant' && message.run)?.run
  const messageId = crypto.randomUUID()
  session.messages.push({
    id: messageId, role: 'assistant', kind: 'tool', content: '', status: 'streaming', run: cliRunCheckpoint(messageId, previous),
    steps: [{ id: call.id, kind: 'tool', name: call.name, arguments: JSON.stringify(safeArgs),
      ...describeActivity(call.name, safeArgs, 'running'), status: 'running', startedAt: Date.now() }],
  })
  const abort = new AbortController()
  store.chatAborts.set(session.id, abort)
  void runTool(session.id, messageId, call, abort, attachment).catch(() => undefined)
  return { id: session.id, messageId, accepted: true }
}

async function runTool(sessionId: string, assistantId: string, call: { id: string; name: string; arguments: string }, abort: AbortController, attachment?: ReturnType<typeof cliAttachment>) {
  const session = () => store.liveSession(sessionId)
  const browserId = () => session()?.browserId || ''
  const message = () => session()?.messages.find(item => item.id === assistantId)
  const activityArgs = JSON.parse(message()?.steps[0]?.arguments || '{}')
  const gate = createBrowserControlGate(sessionId, abort.signal)
  const commandTools = hostCommandCatalog(() => cliToolCatalog(browserId() ? peekAppBrowserUrl(browserId()) : ''))
  const owner = session()!
  const liveProof = cliProofs.get(owner) ?? new LiveOperationProof()
  cliProofs.set(owner, liveProof)
  const run = createRunController({
    run: message()!.run!, signal: abort.signal, browserId, liveProof, readOperationDocument,
    browserReadScope: id => ({ revision: browserControlRevision(sessionId), url: peekAppBrowserUrl(id) }),
    popupNavigation: (opener, ref) => capturePopupNavigation(session(), opener, ref, peekAppBrowserUrl),
    changed: run => store.patchMessage(sessionId, assistantId, { run }), checkpoint: store.flushChatCheckpoint,
    validateTool: async tool => validateToolCall(await commandTools(tool.name), tool),
    prepareBrowser: () => ensureAgentBrowser(sessionId), browserTabs: () => browserIdsForChat(session()),
    selectBrowser: async id => {
      if (!session() || !browserIdsForChat(session()).includes(id) || !listAppBrowsers().some(tab => tab.id === id)) return false
      bindChatBrowser(sessionId, id)
      return await ensureAgentBrowser(sessionId) === id
    },
  })
  run.state('running')
  const stopApprovalWatch = watch(() => Boolean(pendingAgentApproval(sessionId)), pending => run.state(pending ? 'waiting_user' : 'running'))
  const execute = async (tool: typeof call): Promise<string> => {
    return gate.runTool(tool, browserEpoch => run.execute(tool, async expectedBrowserId => {
      const ctx = await createChatToolContext({
        call: tool, sessionId, assistantId, abort: abort.signal, role: 'parent', browserEpoch, expectedBrowserId,
        invokeHostTool: (name, args) => host(name, args),
      })
      if (tool.id === call.id && (call.name === 'delete_folder' || call.name === 'delete_subject')) ctx.cliDeleteCallId = call.id
      if (tool.id === call.id && call.name === 'question_server' && (activityArgs.action === 'start' || activityArgs.action === 'stop')) {
        ctx.cliServerCall = { id: call.id, action: activityArgs.action }
      }
      return executeChatTool({ call: tool, ctx })
    }))
  }
  const host = createHostToolRunner({ executeTool: execute, liveTools: commandTools }, call.id)
  let savedFinal = false
  try {
    // 复用浏览器接管、策略、运行包授权、操作回执和持久检查点校验。
    if (attachment) {
      await grantAttachments(sessionId, [attachment], abort.signal)
      const current = session()
      if (!current) throw new Error('对话已删除')
      current.attachments = [attachment, ...(current.attachments || []).filter(item => item.filePath !== attachment.filePath)]
      call.arguments = JSON.stringify({ ...JSON.parse(call.arguments), file_id: attachment.fileId })
    }
    await gate.liveContext()
    // Keep the initial checkpoint for new tabs, file actions and other tools.
    if (!await canDeferCliCheckpoint(call, browserId(), Boolean(attachment))) await store.flushChatCheckpoint()
    const result = await redactNative(await execute(call))
    if (call.name.startsWith('browser_')) retainCliBrowser(browserId())
    let error = ''
    let parsed: any
    try { parsed = JSON.parse(result); if (parsed && (parsed.ok === false || parsed.error || parsed.denied)) error = String(parsed.error || '工具未成功执行') } catch { /* Text tool result. */ }
    const status = error ? 'failed' : 'done'
    const taskOutcome = !error && parsed?.workflowPending === true && typeof parsed.workflow_id === 'string'
      ? parsed.result?.status === 'needs_review' ? 'blocked' : 'incomplete'
      : undefined
    store.patchStep(sessionId, assistantId, call.id, { result, status, detail: error || undefined, finishedAt: Date.now(),
      ...describeActivity(call.name, activityArgs, status, parsed) })
    if (error) {
      run.fail(new Error(error))
      store.patchMessage(sessionId, assistantId, { status, error })
    } else {
      const current = message()
      if (current) current.taskOutcome = taskOutcome
      await run.finish(taskOutcome ? 'blocked' : 'completed')
      // Persisted terminal runs are restored as done. Expose success to CLI
      // consumers only after the result and outcome have reached secure storage.
      if (current && !abort.signal.aborted && (current.run?.status === 'completed' || current.run?.status === 'blocked')) {
        current.status = 'done'
        savedFinal = true
      }
    }
  } catch (error) {
    if (!abort.signal.aborted) run.fail(error)
    const detail = await redactNative(error instanceof Error ? error.message : String(error))
    store.patchStep(sessionId, assistantId, call.id, { status: 'failed', detail, finishedAt: Date.now(),
      ...describeActivity(call.name, activityArgs, 'failed') })
    store.patchMessage(sessionId, assistantId, { status: abort.signal.aborted ? 'stopped' : 'failed', taskOutcome: undefined, error: detail })
  } finally {
    stopApprovalWatch(); run.dispose()
    if (store.chatAborts.get(sessionId) === abort) store.chatAborts.delete(sessionId)
    if (!savedFinal) await store.flushChatCheckpoint().catch(() => undefined)
  }
}
