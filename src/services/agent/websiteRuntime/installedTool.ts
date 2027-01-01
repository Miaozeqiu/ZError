import { packageWaitFor, registerPackageWait, savePackageCheckpoint } from './submissionWait'
import { registerWebsiteServices } from './services'
import type { ChatToolContext } from '../toolContext'
import { takeCourseCovers } from '../siteCourses'
import { installedWebsiteRuntimeTool, websiteRuntimeAuthorityActive, onWebsiteRepositoryChanged } from '../websiteRepository'
import { getAgentPolicy } from '../agentPolicy'
import { getBrowserState, onAppBrowserClosed } from '../../browser/appBrowser'
import { browserCapabilities } from '../../browser/capabilities'
import { callProtocol } from '../../browser/protocol'
import { browserDocuments, sameBrowserDocument, type BrowserDocument } from '../../browser/documents'
import { watch } from 'vue'
import { redactNative } from '../../security/secureStore'
import { executeWebsitePackage, type WebsiteHost } from './execute'
import { waitForWebsitePage } from './pageEvents'
import { WEBSITE_TOOL_TIMEOUT_MS, websiteUrlInScope, type WebsiteCommandName } from './protocol'
import { scopedWebsiteHost } from './scopedHost'
import { websiteCheckpoints, sameWorkflowInput, type WebsiteCheckpoint } from './checkpoints'
import { validateWebsiteRuntime, verifyWebsiteRuntime } from './protocol'

const activeInvocations = new Map<string, { background: boolean; control: AbortController; finished: Promise<void> }>()
const restoreDelays = [200, 400, 800, 1500, 2500, 4000, 5000, 6000, 7000, 8000]
const retryableReads = new Set<WebsiteCommandName>(['document.list', 'document.frames', 'document.query', 'document.value', 'document.compare', 'media.read'])
const isDocumentTimeout = (error: unknown) =>
  /^(?:浏览器文档操作失败 )?\[(?:Page\.(?:getFrameTree|createIsolatedWorld)|DOM\.(?:getFrameOwner|describeNode)|Runtime\.evaluate): timeout\]$/
    .test(error instanceof Error ? error.message : String(error))
export async function executeInstalledWebsiteTool(name: string, args: unknown, ctx: ChatToolContext, browserId: string, options: { background?: boolean } = {}) {
  // A tab can belong to a parent chat and a subagent. They still share one document.
  const key = browserId
  let previous = activeInvocations.get(key)
  if (previous?.background && !options.background) {
    previous.control.abort(new DOMException('前台操作接管', 'AbortError'))
    await previous.finished
    ctx.abort.throwIfAborted()
    previous = activeInvocations.get(key)
  }
  if (previous) return JSON.stringify({ ok: false, reason: 'busy', error: '当前标签已有网站流程正在运行' })
  let finish!: () => void
  const invocation = { background: options.background === true, control: new AbortController(), finished: new Promise<void>(resolve => { finish = resolve }) }
  activeInvocations.set(key, invocation)
  try { return await runInstalledWebsiteTool(name, args, ctx, browserId, invocation.background, invocation.control) }
  finally { if (activeInvocations.get(key) === invocation) activeInvocations.delete(key); finish() }
}

async function runInstalledWebsiteTool(name: string, args: unknown, ctx: ChatToolContext, browserId: string, background: boolean, scope: AbortController) {
  let installed = installedWebsiteRuntimeTool(name)
  if (!installed || !ctx.invokeHostTool) return JSON.stringify({ ok: false, reason: 'invalid', error: '网站工具未安装或运行时不可用' })
  let saved: WebsiteCheckpoint | undefined
  try {
    saved = (await websiteCheckpoints.list(ctx.sessionId)).find(entry => entry.name === name)
    if (saved) {
      if (saved.browserId !== browserId || saved.installed.source !== installed.source || !sameWorkflowInput(saved.input, args)
        || saved.installed.host !== installed.host || saved.installed.siteId !== installed.siteId) {
        return JSON.stringify({ ok: false, reason: 'workflow_conflict', workflow_id: saved.id, error: '存在其他范围的未完成流程，请先查看或处理检查点' })
      }
      const runtime = validateWebsiteRuntime(saved.installed.runtime, installed.siteId)
      await verifyWebsiteRuntime(runtime)
      const tool = runtime.tools.find(tool => tool.name === installed!.tool.name)
      if (!tool) throw new Error('检查点缺少原工具定义')
      installed = { ...saved.installed, runtime, tool, authority: installed.authority }
    }
  } catch (error) {
    return JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })
  }
  const pinned = installed
  if (background && !pinned.runtime.automations?.some(row => row.event === 'page' && row.tool === pinned.tool.name)) {
    return JSON.stringify({ ok: false, reason: 'invalid', error: '此工具未声明后台自动运行权限' })
  }
  const checkpointId = saved?.id ?? crypto.randomUUID()
  let checkpointWritten = Boolean(saved)
  const abort = () => scope.abort(ctx.abort.reason)
  ctx.abort.addEventListener('abort', abort, { once: true })
  if (ctx.abort.aborted) abort()
  const active = () => ctx.browserId() === browserId && websiteRuntimeAuthorityActive(pinned)
  const revoke = () => { if (!active()) scope.abort(new Error('网站工具的执行权已撤销')) }
  const stopRepository = onWebsiteRepositoryChanged(host => { if (host === installed.host) revoke() })
  const stopBrowser = onAppBrowserClosed(id => { if (id === browserId) scope.abort(new Error('浏览器已关闭')) })
  const stopSelection = watch(() => ctx.browserId(), revoke, { flush: 'sync' })
  let remaining = WEBSITE_TOOL_TIMEOUT_MS, started = performance.now()
  let deadline: ReturnType<typeof setTimeout> | undefined
  const timeoutError = new Error('网站工具超过单次执行时间限制')
  const frameTimeout = new Error('读取网页文档超时。请保留当前页面，先核对上次操作，不要重复执行。')
  const resume = () => {
    if (scope.signal.aborted) return
    started = performance.now()
    deadline = setTimeout(() => scope.abort(timeoutError), Math.max(0, remaining))
  }
  const pause = () => { clearTimeout(deadline); remaining -= performance.now() - started }
  resume()
  const services = registerWebsiteServices({ ctx, browserId, host: pinned.host, owner: pinned.host + '\n' + (pinned.source || ''), signal: scope.signal, pause, resume, background })
  const scoped = scopedWebsiteHost({ serviceScope: services.id, host: installed.host, browserId, ctx, signal: scope.signal, pause, resume })
  const clearWait = registerPackageWait(browserId, {
    signal: scope.signal, pause, resume,
    submissions: !background && !ctx.parentSessionId && (!ctx.role || ctx.role === 'parent') && saved?.submissions
      ? { ...saved.submissions, sessionId: ctx.sessionId, host: pinned.host } : undefined,
  })
  try {
    let state = saved?.state
    let writes = 0
    let initialDocument = true
    let currentDocuments: BrowserDocument[] = []
    // A scope check after navigation and a package read share the first retry.
    // Only a long query sequence with new visible rows can earn one more, on that document.
    let retries = 0
    let progressDocument: BrowserDocument | undefined
    const visibleRows = new Set<string>()
    const clearProgress = () => { visibleRows.clear(); progressDocument = undefined }
    const inCurrentDocument = (expected: BrowserDocument) => currentDocuments.some(doc => sameBrowserDocument(doc, expected))
    const withDocumentRecovery = async <T>(command: WebsiteCommandName, execute: () => Promise<T>, target?: BrowserDocument): Promise<T> => {
      for (;;) {
        try { return await execute() }
        catch (error) {
          scope.signal.throwIfAborted()
          if (!isDocumentTimeout(error)) throw error
          // A CDP method name alone never makes a call safe to repeat.
          const progressed = command === 'document.query' && target && progressDocument
            && sameBrowserDocument(target, progressDocument) && visibleRows.size >= 3
          if (!retryableReads.has(command) || retries >= 2 || (retries === 1 && !progressed)) throw frameTimeout
          retries++
          clearProgress()
          await waitForWebsitePage(browserId, scope.signal, 750)
          revoke()
          scope.signal.throwIfAborted()
          // A hidden WebView2 renderer can stop responding even though the
          // native tab still knows its URL. Use the existing guarded render
          // lease inside the read retry, never replay input or reload a tab.
          if ((await browserCapabilities()).renderPending) {
            const page = await getBrowserState(browserId).catch(() => null)
            revoke()
            scope.signal.throwIfAborted()
            if (page?.url && websiteUrlInScope(page.url, pinned.host) &&
              (!target || currentDocuments[0]?.url === page.url) && !/\/login/i.test(page.url)) {
              await callProtocol(browserId, 'render_pending', { url: page.url }).catch(() => null)
              revoke()
              scope.signal.throwIfAborted()
            }
          }
          if (target) {
            // A load event wakes us up, but cannot prove the old target is still in scope.
            const fresh = await browserDocuments(browserId, pinned.host).catch(error => {
              throw isDocumentTimeout(error) ? frameTimeout : error
            })
            revoke()
            scope.signal.throwIfAborted()
            if (!websiteUrlInScope(fresh.documents[0].url, pinned.host)) throw new Error('网页已离开网站工具的域名范围，请重新核对')
            if (!fresh.documents.some(doc => sameBrowserDocument(doc, target))) throw new Error('当前文档已更换，请重新读取')
          }
        }
      }
    }
    const host: WebsiteHost = {
      signal: scope.signal, browserId,
      readOnly: () => ctx.role === 'explore' || getAgentPolicy().permissionMode === 'strict',
      isActive: active,
      popupPending: () => Boolean(packageWaitFor(browserId)?.selectPopup),
      documents: () => currentDocuments,
      currentUrl: async allowFrames => {
        // Only the initial scope check may wait for a restored about:blank tab.
        let state
        for (let attempt = 0; ; attempt++) {
          scope.signal.throwIfAborted()
          try { state = await withDocumentRecovery('document.list', () => browserDocuments(browserId, pinned.host)); break }
          catch (error) {
            if (!initialDocument || !String(error).includes('当前页面不在网站授权范围内')) throw error
            // The tab cache may still say "personal space" while the new WebView
            // has no document. Its live URL can only veto a wait, never grant access.
            const page = await getBrowserState(browserId).catch(() => null)
            scope.signal.throwIfAborted()
            if (page?.url && page.url !== 'about:blank' && !websiteUrlInScope(page.url, installed.host)) throw error
            if (attempt >= restoreDelays.length) throw timeoutError
            await waitForWebsitePage(browserId, scope.signal, restoreDelays[attempt]!)
          }
        }
        initialDocument = false
        currentDocuments = state.documents
        if (progressDocument && !inCurrentDocument(progressDocument)) clearProgress()
        if (!allowFrames && (state.documents.length > 1 || state.blockedFrames > 0)) throw new Error('包含 iframe 的页面请使用绑定文档身份的 document 命令')
        return state.documents[0].url
      },
      scoped: async (command, input) => {
        if (!retryableReads.has(command)) clearProgress()
        const target = command === 'document.query' ? input.document as BrowserDocument : undefined
        const receipt = await withDocumentRecovery(command, async () => {
          const result: Record<string, unknown> = await scoped.execute(command, input)
          if (result.ok === false && isDocumentTimeout(result.error)) throw result.error
          return result
        }, target)
        if (retries === 1 && target && inCurrentDocument(target) && receipt.ok === true && !receipt.error && !receipt.denied
          && !receipt.loading && !receipt.resultUncertain && Array.isArray(receipt.nodes)) {
          const node = receipt.nodes.find(row => row?.visible === true)
          if (node) {
            if (progressDocument && !sameBrowserDocument(progressDocument, target)) clearProgress()
            progressDocument = target
            // Count one distinct match per successful read, not a wide query's entire list.
            if (visibleRows.size < 3) visibleRows.add(node.selector || String(input.selector))
          }
        }
        return await redactNative(receipt)
      },
      checkpoint: async nextState => {
        await savePackageCheckpoint(browserId, () => websiteCheckpoints.save({
          id: checkpointId, sessionId: ctx.sessionId, browserId, name, installed: pinned,
          input: args as Record<string, unknown>, state: nextState, updatedAt: Date.now(),
        }))
        state = nextState
        checkpointWritten = true
        writes++
        return { ok: true, checkpoint_id: checkpointId }
      },
      invoke: async (tool, input) => {
        clearProgress()
        const output = await ctx.invokeHostTool!(tool, input)
        return await redactNative(output)
      },
      delay: ms => new Promise((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(new DOMException('已停止', 'AbortError')) }
        const timer = setTimeout(() => { scope.signal.removeEventListener('abort', abort); resolve() }, ms)
        scope.signal.addEventListener('abort', abort, { once: true })
        if (scope.signal.aborted) abort()
      }),
      waitForPage: ms => waitForWebsitePage(browserId, scope.signal, ms),
    }
    const resumeInput = () => state ? { state, checkpoint_id: checkpointId, requiresObservation: true } : undefined
    let result, observed = false, readOnly = true
    for (let batch = 0; ; batch++) {
      const before = writes
      result = await executeWebsitePackage(pinned, args, host, resumeInput())
      observed = result.observed || (result.read_only && observed)
      readOnly &&= result.read_only
      const outcome = result.result as Record<string, unknown>
      // 仅在运行包保存了新的检查点并明确请求继续时，原任务直接进入下一批。
      if (background || batch >= 31 || writes === before || outcome.workflowPending !== true || outcome.workflowContinue !== true) break
      // 每批有独立的活跃执行预算；整个流程仍受批数、取消信号和原站点授权约束。
      clearTimeout(deadline)
      remaining = WEBSITE_TOOL_TIMEOUT_MS
      resume()
    }
    result = { ...result, observed, read_only: readOnly }
    const covers = takeCourseCovers(name, result.result, result.repository)
    if (covers) ctx.setCourseCovers?.(covers)
    if (!checkpointWritten) return JSON.stringify(await redactNative(result))
    const workflowPending = (result.result as Record<string, unknown>).workflowPending === true
    if (!workflowPending) await websiteCheckpoints.remove(ctx.sessionId, checkpointId)
    // 恢复入口的调用名是 browser_workflows，业务回执仍须绑定原网站工具和检查点。
    return JSON.stringify(await redactNative({ ...result, workflow_id: checkpointId, workflow_tool: name, workflowPending }))
  } catch (error) {
    if (ctx.abort.aborted) throw error
    if (error === frameTimeout || error === timeoutError || scope.signal.reason === timeoutError) {
      return JSON.stringify({ ok: false, reason: 'website_tool_timeout', error: error === frameTimeout ? frameTimeout.message : timeoutError.message,
        ...(checkpointWritten ? { workflow_id: checkpointId, workflow_tool: name, workflowPending: true } : {}) })
    }
    return JSON.stringify(await redactNative({ ok: false, error: error instanceof Error ? error.message : String(error) }))
  } finally {
    clearTimeout(deadline)
    scoped.dispose(); services.dispose()
    ctx.abort.removeEventListener('abort', abort)
    stopRepository(); stopBrowser(); stopSelection()
    clearWait()
  }
}
