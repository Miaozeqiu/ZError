import { serviceMutation } from './serviceBroker'
import { withWebsiteSandbox } from './sandbox'
import { websiteHostAwait } from './abortable'
import { loginEvidence } from './loginEvidence'
import { sameBrowserDocument, type BrowserDocument } from '../../browser/documents'
import { validateWebsiteValue, verifyWebsiteRuntime, websiteUrlInScope, type InstalledWebsiteTool, type WebsiteCommandName } from './protocol'

export type WebsiteHost = {
  signal: AbortSignal
  browserId: string
  readOnly: () => boolean
  isActive: () => boolean
  popupPending?: () => boolean
  documents?: () => readonly BrowserDocument[]
  currentUrl: (scopedDocument?: boolean) => Promise<string>
  invoke: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>
  waitForPage: (timeoutMs: number) => Promise<Record<string, unknown>>
  delay: (ms: number) => Promise<void>
  scoped?: (command: WebsiteCommandName, args: Record<string, unknown>) => Promise<Record<string, unknown>>
  checkpoint?: (state: Record<string, unknown>) => Promise<Record<string, unknown>>
}
const objectSchema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object', properties, required, additionalProperties: false,
})
const string = { type: 'string' }
const target = { ref: string }
const effect = { type: 'string', enum: ['interact', 'draft', 'submit'] }
const clickEffect = { ...effect, enum: [...effect.enum, 'accept_terms'] }
const document = objectSchema({ frameId: string, loaderId: string, url: string }, ['frameId', 'loaderId', 'url'])
const locator = { selector: string, nth: { type: 'integer', minimum: 1, maximum: 100 } }
const element = { document, ...locator }
export const documentEdits = { type: 'array', minItems: 1, maxItems: 12, items: { anyOf: [
  objectSchema({ ...locator, action: { type: 'string', enum: ['click'] } }, ['action', 'selector']),
  objectSchema({ ...locator, action: { type: 'string', enum: ['fill'] }, text: string }, ['action', 'selector', 'text']),
] } }
const commands: Record<WebsiteCommandName, { tool?: string; scoped?: boolean; mutates: boolean; schema: Record<string, unknown> }> = {
  'context.publish': { scoped: true, mutates: false, schema: objectSchema({ document, json: string }, ['document', 'json']) },
  'resource.read': { scoped: true, mutates: false, schema: objectSchema({ id: string, offset: { type: 'integer', minimum: 0, maximum: 1048576 }, length: { type: 'integer', minimum: 1, maximum: 8192 } }, ['id', 'offset', 'length']) },
  'browser.observe': { tool: 'browser_get_page', mutates: false, schema: objectSchema({}) },
  'browser.navigate': { tool: 'browser_navigate', mutates: true, schema: objectSchema({ url: string }, ['url']) },
  'browser.click': { tool: 'browser_click', mutates: true, schema: objectSchema({ ...target, effect: clickEffect }, ['ref']) },
  'browser.fill': { tool: 'browser_type', mutates: true, schema: objectSchema({ ...target, text: string }, ['ref', 'text']) },
  'browser.press': { tool: 'browser_press', mutates: true, schema: objectSchema({ effect, key: { type: 'string', enum: ['Enter', 'Tab', 'Escape', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] } }, ['key']) },
  'browser.scroll': { tool: 'browser_scroll', mutates: true, schema: objectSchema({ amount: { type: 'integer', minimum: -10000, maximum: 10000 } }, ['amount']) },
  'browser.wait': { mutates: false, schema: objectSchema({ ms: { type: 'integer', minimum: 0, maximum: 30000 } }, ['ms']) },
  'page.wait': { mutates: false, schema: objectSchema({ timeoutMs: { type: 'integer', minimum: 1, maximum: 30000 } }, ['timeoutMs']) },
  'document.list': { scoped: true, mutates: false, schema: objectSchema({}) },
  'document.frames': { scoped: true, mutates: false, schema: objectSchema(element, ['document', 'selector']) },
  'document.query': { scoped: true, mutates: false, schema: objectSchema({ ...element, attributes: { type: 'array', maxItems: 12, items: string }, limit: { type: 'integer', minimum: 1, maximum: 40 }, offset: { type: 'integer', minimum: 0, maximum: 10000 }, textLimit: { type: 'integer', minimum: 1, maximum: 12000 } }, ['document', 'selector', 'limit']) },
  'document.glyphs': { scoped: true, mutates: false, schema: objectSchema({ ...element, characters: string,
    raster: objectSchema({ size: { type: 'integer', minimum: 32, maximum: 512 }, fontSize: { type: 'integer', minimum: 16, maximum: 512 }, baseline: { type: 'integer', minimum: 0, maximum: 512 }, threshold: { type: 'integer', minimum: 0, maximum: 255 }, coarse: { type: 'integer', minimum: 8, maximum: 32 }, fine: { type: 'integer', minimum: 8, maximum: 32 } }, ['size', 'fontSize', 'baseline', 'threshold', 'coarse', 'fine']) }, ['document', 'selector', 'characters', 'raster']) },
  'document.reveal': { scoped: true, mutates: true, schema: objectSchema(element, ['document', 'selector']) },
  'document.scroll': { scoped: true, mutates: true, schema: objectSchema({ ...element, amount: { type: 'integer', minimum: -10000, maximum: 10000 }, pdfPage: { type:'integer', minimum:1, maximum:9999 } }, ['document', 'selector', 'amount']) },
  'document.select': { scoped: true, mutates: true, schema: objectSchema({ ...element, index: { type: 'integer', minimum: 1, maximum: 10000 } }, ['document', 'selector', 'index']) },
  'document.value': { scoped: true, mutates: false, schema: objectSchema(element, ['document', 'selector']) },
  'document.image': { scoped: true, mutates: false, schema: objectSchema(element, ['document', 'selector']) },
  'document.compare': { scoped: true, mutates: false, schema: objectSchema({ ...element, text: string }, ['document', 'selector', 'text']) },
  'document.navigate': { scoped: true, mutates: true, schema: objectSchema({ document, url: string }, ['document', 'url']) },
  'document.click': { scoped: true, mutates: true, schema: objectSchema({ ...element, effect: clickEffect }, ['document', 'selector']) },
  'document.fill': { scoped: true, mutates: true, schema: objectSchema({ ...element, text: string }, ['document', 'selector', 'text']) },
  'document.edit': { scoped: true, mutates: true, schema: objectSchema({ document, edits: documentEdits }, ['document', 'edits']) },
  'media.read': { scoped: true, mutates: false, schema: objectSchema(element, ['document', 'selector']) },
  'media.transcribe': { scoped: true, mutates: false, schema: objectSchema({ document, selector: string,
    sources: { type: 'array', minItems: 1, maxItems: 13, items: string }, language: { type: 'string', enum: ['auto', 'en', 'zh', 'ja'] },
    dialogue: { type: 'boolean' },
  }, ['document', 'selector', 'sources', 'language']) },
  'media.wait': { scoped: true, mutates: false, schema: objectSchema({ ...element, until: { type: 'string', enum: ['ended', 'playing', 'paused'] }, timeoutMs: { type: 'integer', minimum: 1, maximum: 30000 } }, ['document', 'selector', 'until', 'timeoutMs']) },
  'media.play': { scoped: true, mutates: true, schema: objectSchema(element, ['document', 'selector']) },
  'media.pause': { scoped: true, mutates: true, schema: objectSchema(element, ['document', 'selector']) },
  'media.mute': { scoped: true, mutates: true, schema: objectSchema({ ...element, muted: { type: 'boolean' } }, ['document', 'selector', 'muted']) },
  'credentials.request': { scoped: true, mutates: true, schema: objectSchema({ document, replaceRejected: { type: 'boolean' } }, ['document']) },
  'credentials.fill': { scoped: true, mutates: true, schema: objectSchema({ ...element, credential_id: string, field: { type: 'string', enum: ['account', 'password'] } }, ['document', 'selector', 'credential_id', 'field']) },
  'service.session': { scoped: true, mutates: false, schema: objectSchema({ service: { type: 'string', enum: ['account'] }, interactive: { type: 'boolean' }, replace: { type: 'boolean' } }, ['service']) },
  'service.check': { scoped: true, mutates: false, schema: objectSchema({ session_id: string }, ['session_id']) },
  'service.request': { scoped: true, mutates: false, schema: objectSchema({ session_id: string, path: string, method: { type: 'string', enum: ['GET', 'POST'] }, token_location: { type: 'string', enum: ['query', 'header'] }, token_name: string,
    query: { type: 'array', maxItems: 32, items: objectSchema({ name: string, value: string }, ['name', 'value']) }, json: string, payload_id: string }, ['session_id', 'path', 'method', 'token_location']) },
  'service.read': { scoped: true, mutates: false, schema: objectSchema({ session_id: string, request_id: string, pointer: string, offset: { type: 'integer', minimum: 0, maximum: 10000 }, limit: { type: 'integer', minimum: 1, maximum: 32 } }, ['session_id', 'request_id', 'pointer']) },
  'payload.from_state': { scoped: true, mutates: false, schema: objectSchema({ session_id: string, keys: { type: 'array', maxItems: 512, items: string }, json: string, pointer: string, source_pointer: string }, ['session_id', 'keys', 'json', 'pointer', 'source_pointer']) },
  'payload.create': { scoped: true, mutates: false, schema: objectSchema({ json: string }, ['json']) },
  'payload.append': { scoped: true, mutates: false, schema: objectSchema({ payload_id: string, pointer: string, json: string }, ['payload_id', 'pointer', 'json']) },
  'state.read': { scoped: true, mutates: false, schema: objectSchema({ session_id: string, key: string }, ['session_id', 'key']) },
  'state.write': { scoped: true, mutates: true, schema: objectSchema({ session_id: string, key: string, json: { anyOf: [string, { type: 'null' }] } }, ['session_id', 'key', 'json']) },
  'knowledge.search': { scoped: true, mutates: false, schema: objectSchema({ title: string, type: { type: 'string', enum: ['single', 'multiple', 'judgement', 'completion'] }, options: string }, ['title', 'type']) },
  'model.generate': { scoped: true, mutates: true, schema: objectSchema({
    prompt: string, system: string, role: { type: 'string', enum: ['answer', 'agent'] }, disableThinking: { type: 'boolean' },
  }, ['prompt', 'system']) },
  'questions.publish': { scoped: true, mutates: false, schema: objectSchema({ document, assignmentId: string, title: string, total: { type: 'integer', minimum: 0, maximum: 10000 }, phase: { type: 'string', enum: ['read', 'result'] },
    questions: { type: 'array', maxItems: 8, items: objectSchema({ question_id: string, number: { type: 'integer', minimum: 1 }, order: { type: 'integer', minimum: 1 }, type: string, stem: string, status: string, source: { type: 'string', enum: ['bank', 'agent'] },
      options: { type: 'array', maxItems: 32, items: objectSchema({ label: string, text: string }, ['label', 'text']) }, actual: objectSchema({ choices: { type: 'array', maxItems: 32, items: string }, blanks: { type: 'array', maxItems: 32, items: string } }) }, ['question_id', 'number', 'order', 'type', 'stem', 'status', 'options', 'actual']) } }, ['document', 'assignmentId', 'total', 'phase', 'questions']) },
  'workflow.checkpoint': { scoped: true, mutates: false, schema: objectSchema({ state: { type: 'object' } }, ['state']) },
}
/** 宿主逐条校验仓库发出的命令；运行包无法直接访问输入输出接口。 */
export async function executeWebsitePackage(binding: InstalledWebsiteTool, input: unknown, host: WebsiteHost, resume?: Record<string, unknown>) {
  const pinned: InstalledWebsiteTool = JSON.parse(JSON.stringify(binding))
  const active = () => {
    host.signal.throwIfAborted()
    if (!host.isActive()) throw new Error('网站工具已卸载或来源已改变')
  }
  active()
  validateWebsiteValue(input, pinned.tool.parameters, '网站工具参数')
  await verifyWebsiteRuntime(pinned.runtime)
  const resourceBytes = new Map<string, Uint8Array>()
  active()
  // Optional API 2 extensions are advertised out of band. Older hosts reject
  // unknown command arguments before a package can inspect a failure receipt.
  const features = pinned.tool.commands.includes('media.transcribe') ? { mediaDialogue: true } : undefined
  const payload = JSON.stringify({ tool: pinned.tool.name, args: input, features, ...(resume ? { resume } : {}) })
  const source = `${pinned.runtime.bundle.code}\n;const __websiteTask = ZErrorSitePackage.create(${payload}); (json => JSON.stringify(__websiteTask.next(JSON.parse(json))))`
  return withWebsiteSandbox(source, async next => {
    let requiresResumeRead = Boolean(resume), observed = false, mutated = false
    // This is evidence for the completion check only. Navigation remains a
    // mutation for permissions, checkpointing, recovery and login checks.
    let navigationOnly = !resume
    const login = !resume && pinned.tool.name === 'login' ? loginEvidence() : undefined
    let identified: BrowserDocument | undefined
    let linkSource: Map<string, BrowserDocument> | undefined
    const checkLanding = () => {
      if (!linkSource) return
      const before = linkSource
      if (host.popupPending?.() || host.documents?.().some(doc => {
        const old = before.get(doc.frameId)
        return !old || !sameBrowserDocument(doc, old)
      })) {
        linkSource = undefined
        observed = false
      }
    }
    let receiptJson = 'null'
    for (let index = 0; index < 512; index++) {
      active()
      const step = next(receiptJson) as { done?: unknown; value?: unknown } | null
      let response: unknown = null
      if (!step || typeof step !== 'object' || typeof step.done !== 'boolean') throw new Error('网站流程回执无效')
      if (step.done) {
        if (requiresResumeRead) throw new Error('流程恢复后必须先核对实际页面')
        validateWebsiteValue(step.value, pinned.tool.result, '网站工具结果')
        checkLanding()
        // A single document.list can identify a detail tab and suggest
        // returning to its opener. It is never evidence of the requested data.
        const top = index === 1 && identified ? host.documents?.()[0] : undefined
        return { ok: true, observed, read_only: !mutated,
          ...(top && identified && sameBrowserDocument(identified, top) ? { document_list_only: true } : {}),
          ...(mutated && navigationOnly && !linkSource ? { navigation_only: true } : {}),
          ...(observed && login?.confirmed(step.value, host.documents?.()[0]) ? { authentication_only: true } : {}),
          repository: { id: pinned.siteId, host: pinned.host, revision: pinned.revision, sha256: pinned.runtime.bundle.sha256 }, result: step.value }
      }
      if (host.popupPending?.()) throw new Error('点击已打开新标签，请先核对新页面，不要重复点击')
      const command = step.value as { op?: unknown; args?: unknown } | null
      if (!command || typeof command.op !== 'string' || !Object.hasOwn(commands, command.op)
        || !pinned.tool.commands.includes(command.op as WebsiteCommandName)) throw new Error('网站流程请求了未声明的宿主能力')
      const spec = commands[command.op as WebsiteCommandName]
      validateWebsiteValue(command.args, spec.schema, '宿主命令参数')
      const args = command.args as Record<string, unknown>
      const mutation = spec.mutates || serviceMutation(command.op, args)
      if (mutation && host.readOnly()) throw new Error('当前权限只允许网站工具读取页面')
      if (mutation && requiresResumeRead) throw new Error('流程恢复后先读取实际页面，不得直接重放操作')
      if (command.op === 'workflow.checkpoint' && requiresResumeRead) throw new Error('恢复核对前不能覆盖检查点')
      const localResource = command.op === 'resource.read'
      // Public, hash-pinned package assets do not access a tab. Avoid a native
      // frame-tree round trip for every small resource page; real DOM operations
      // still revalidate the current realm and exact document below.
      if (!localResource && (!websiteUrlInScope(await websiteHostAwait(host.signal, () => host.currentUrl(spec.scoped || ['browser.wait', 'page.wait'].includes(String(command.op)))), pinned.host)
        || ['browser.navigate', 'document.navigate'].includes(command.op) && !websiteUrlInScope(String(args.url), pinned.host))) {
        throw new Error('网站工具试图操作其域名范围之外的网页')
      }
      active()
      // 依据实际发出的宿主命令记录本次调用，不能由仓库自行声明只读。
      checkLanding()
      if (command.op === 'workflow.checkpoint' || (mutation && linkSource)) {
        navigationOnly = false
        linkSource = undefined
      }
      // A synchronous redirect can already have replaced the frame by the
      // time click returns. Use the scoped list from before dispatch.
      const beforeClick = navigationOnly && command.op === 'document.click' ? host.documents?.() : undefined
      if (mutation) mutated = true
      if (spec.mutates && /^(?:browser\.|document\.|media\.|credentials\.)/.test(command.op)) observed = false
      if (command.op === 'resource.read') {
        const resource = pinned.runtime.resources?.find(row => row.id === args.id)
        if (!resource) throw new Error('运行包未声明此资源')
        let bytes = resourceBytes.get(resource.id)
        if (!bytes) { bytes = Uint8Array.from(atob(resource.data), ch => ch.charCodeAt(0)); resourceBytes.set(resource.id, bytes) }
        const offset = Number(args.offset), end = Math.min(bytes.length, offset + Number(args.length))
        if (offset >= bytes.length) throw new Error('网站资源读取越界')
        response = { ok: true, bytes: Array.from(bytes.subarray(offset, end)), total: bytes.length, next_offset: end < bytes.length ? end : -1 }
      } else if (command.op === 'workflow.checkpoint') {
        if (!host.checkpoint) throw new Error('宿主未提供持久流程检查点')
        response = await websiteHostAwait(host.signal, () => host.checkpoint!(args.state as Record<string, unknown>))
      } else if (spec.scoped) {
        if (!host.scoped) throw new Error('宿主未提供文档或凭据能力')
        response = await websiteHostAwait(host.signal, () => host.scoped!(command.op as WebsiteCommandName, args))
      } else if (command.op === 'browser.wait') {
        await websiteHostAwait(host.signal, () => host.delay(Number(args.ms)))
        response = { ok: true }
      } else if (command.op === 'page.wait') {
        response = await websiteHostAwait(host.signal, () => host.waitForPage(Number(args.timeoutMs)))
      } else {
        response = await websiteHostAwait(host.signal, () => host.invoke(spec.tool!, args))
      }
      active()
      const receipt = response as Record<string, unknown> | null
      if (!resume && index === 0 && command.op === 'document.list' && receipt?.ok === true
        && !receipt.error && !receipt.denied && !receipt.resultUncertain && Array.isArray(receipt.documents)) {
        identified = receipt.documents[0]
      }
      login?.record(command.op, args, mutation, receipt)
      if (mutation && navigationOnly) {
        if (receipt?.ok !== true || receipt.error || receipt.denied || receipt.dispatched === false || receipt.resultUncertain ||
          (args.effect !== undefined && args.effect !== 'interact')) navigationOnly = false
        else if (command.op === 'document.click' && receipt.navigation_target === 'link') {
          if (beforeClick?.length) linkSource = new Map(beforeClick.map(doc => [doc.frameId, doc]))
          else navigationOnly = false
        } else if (command.op === 'document.click') navigationOnly = receipt.navigation_target === 'tab'
        else navigationOnly = command.op === 'document.navigate' || command.op === 'browser.navigate'
      }
      const actualRead = command.op === 'browser.observe'
        ? typeof receipt?.snapshot === 'string' && Boolean(receipt.snapshot.trim())
        : (command.op === 'document.query' || command.op === 'media.read') && receipt?.ok === true
      if (actualRead && receipt?.ok !== false && !receipt?.error && receipt?.denied !== true) { requiresResumeRead = false; observed = true }
      // A redirect must be checked before any page data is returned to package code.
      if (!localResource && !websiteUrlInScope(await websiteHostAwait(host.signal, () => host.currentUrl(spec.scoped || ['browser.wait', 'page.wait'].includes(String(command.op)))), pinned.host)) throw new Error('网页已离开网站工具的域名范围，请重新核对')
      receiptJson = JSON.stringify(response) ?? 'null'
      if (new TextEncoder().encode(receiptJson).length > 128 * 1024) throw new Error('网站命令结果超过大小限制')
    }
    throw new Error('网站流程超过执行预算')
  })
}
