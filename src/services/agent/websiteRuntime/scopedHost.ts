import { finishPackageWatch, startNativeWatch, stopNativeWatch, nativeWatchFor, type NativeVideoTick } from '../../browser/videoWatch'
import { publishWebsiteObservation } from './observations'
import { serviceMutation } from './serviceBroker'
import type { ChatToolContext } from '../toolContext'
import type { WebsiteCommandName } from './protocol'
import { requestChatLogin } from '../chatLogin'
import { browserDocuments, documentRecord, sameBrowserDocument, type BrowserDocument } from '../../browser/documents'
import { Channel, invoke as invokeNative } from '@tauri-apps/api/core'

type References = { account: string; password: string }
type Grant = { document: BrowserDocument; references: References; fields: Set<string> }
const mediaTick = (value: Record<string, unknown>): NativeVideoTick | null =>
  value.ok === false || !Number.isFinite(value.duration) ? null : {
    hasVideo: true, current: Number(value.current) || 0, duration: Number(value.duration),
    paused: value.paused === true, ended: value.ended === true, src: String(value.src || ''),
  }
const actions: Partial<Record<WebsiteCommandName, string>> = {
  'document.glyphs': 'glyphs',
  'document.frames': 'frames', 'document.reveal': 'reveal',
  'document.value': 'value', 'document.scroll': 'scroll', 'document.select': 'select', 'document.image': 'image', 'document.compare': 'compare', 'document.navigate': 'navigate', 'document.list': 'list', 'document.query': 'query', 'document.click': 'click', 'document.fill': 'fill', 'document.edit': 'edit',
  'media.read': 'media_read', 'media.play': 'media_play', 'media.pause': 'media_pause', 'media.mute': 'media_mute',
}

export function scopedWebsiteHost(input: {
  host: string; browserId: string; ctx: ChatToolContext; signal: AbortSignal
  pause: () => void; resume: () => void; serviceScope?: string
}) {
  const grants = new Map<string, Grant>()
  let watchKey = '', closed = false, ownedWatchId: number | undefined
  const active = () => { input.signal.throwIfAborted(); if (closed) throw new Error('网站宿主授权已释放') }
  const mediaSamples = new Map<string, Record<string, any>>()
  const transcriptCache = new Map<string, string>()
  const invoke = (action: string, args: Record<string, unknown>) => {
    if (action !== 'media_cancel') active()
    return input.ctx.invokeHostTool!(
    ['list', 'frames', 'query', 'glyphs', 'value', 'image', 'compare', 'media_read', 'media_wait', 'media_cancel', 'media_sources'].includes(action) ? 'browser_package_read' : 'browser_package_act',
    { ...args, host: input.host, action },
    )
  }
  const currentDocument = async (value: unknown) => {
    active()
    const expected = documentRecord(value)
    const current = (await browserDocuments(input.browserId, input.host)).documents.find(row => sameBrowserDocument(row, expected))
    active()
    if (!current) throw new Error('当前文档已更换，请重新读取')
    return current
  }
  return {
    dispose: () => { closed = true; grants.clear(); mediaSamples.clear(); transcriptCache.clear(); if (watchKey && nativeWatchFor(input.browserId)?.watchId === ownedWatchId) stopNativeWatch(input.browserId); watchKey = '' },
    execute: async (command: WebsiteCommandName, args: Record<string, unknown>) => {
      active()
      if (command === 'context.publish') {
        const expected = await currentDocument(args.document)
        const fresh = (await browserDocuments(input.browserId, input.host)).documents
        active()
        if (!fresh.some(row => sameBrowserDocument(row, expected))) throw new Error('当前文档已更换，请重新读取')
        const root = fresh[0]
        publishWebsiteObservation(input.browserId, input.ctx.parentSessionId || input.ctx.sessionId, root.url, String(args.json))
        return { ok: true }
      }
      if (/^(?:service|payload|state|knowledge|model|questions)\./.test(command)) {
        if (!input.serviceScope) throw new Error('宿主未授权通用服务')
        return input.ctx.invokeHostTool!(serviceMutation(command, args) ? 'browser_package_act' : 'browser_package_read',
          { host: input.host, action: 'service', service_scope: input.serviceScope, service_op: command, request: args })
      }
      if (command === 'media.transcribe') {
        const { document, selector, sources, language } = args
        const verify = () => invoke('media_sources', { document, selector, sources })
        const changed = { ok: false, reason: 'media_changed', error: '课程音频已更换，请重新读取' }
        if (!(await verify()).ok) return changed
        const addresses = sources as string[]
        const dialogue = args.dialogue === true
        const key = (source: string) => `${language}\n${dialogue}\n${source}`
        const missing = [...new Set(addresses.filter(source => !transcriptCache.has(key(source))))]
        if (!missing.length) return { ok: true, transcripts: addresses.map(source => transcriptCache.get(key(source))) }
        input.pause()
        try {
          await invokeNative('speech_prepare', { progress: new Channel() })
          if (!(await verify()).ok) return changed
          const transcripts = await invokeNative<string[]>('speech_transcribe_media', {
            documentUrl: documentRecord(document).url, sources: missing, language, dialogue,
          })
          if (!(await verify()).ok) return changed
          if (transcripts.length !== missing.length) throw new Error('课程音频转写结果不完整')
          // 只在本次课程流程内复用材料转写，不把课程内容写入持久缓存。
          const results = new Map(missing.map((source, index) => [key(source), transcripts[index]]))
          const ordered = addresses.map(source => results.get(key(source)) ?? transcriptCache.get(key(source)))
          for (const [id, text] of results) transcriptCache.set(id, text)
          while (transcriptCache.size > 32) transcriptCache.delete(transcriptCache.keys().next().value!)
          return { ok: true, transcripts: ordered }
        } catch (error) {
          active()
          return { ok: false, reason: 'transcription_unavailable', error: String(error) }
        } finally { input.resume() }
      }
      if (command === 'media.wait') {
        const key = JSON.stringify([args.document, args.selector, args.nth])
        if (watchKey !== key) {
          const seed = mediaSamples.has(key) ? mediaTick(mediaSamples.get(key)!) : null
          if (seed) {
            input.signal.throwIfAborted()
            watchKey = key
            ownedWatchId = startNativeWatch(input.browserId, input.ctx.parentSessionId || input.ctx.sessionId, seed, {
              handledByTool: true, readTick: async () => {
                if (closed || input.signal.aborted) return null
                return mediaTick(await invoke('media_read', args))
              },
            })?.watchId
          }
        }
        input.signal.throwIfAborted()
        const wait_id = crypto.randomUUID()
        const cleanup = () => { void invoke('media_cancel', { ...args, wait_id }).catch(() => undefined) }
        input.pause()
        input.signal.addEventListener('abort', cleanup, { once: true })
        const watchId = watchKey === key ? ownedWatchId : undefined
        try {
          const receipt = await invoke('media_wait', { ...args, wait_id })
          if (watchId !== undefined && !closed && !input.signal.aborted && receipt.event === 'ended') {
            const tick = mediaTick(receipt)
            if (tick) finishPackageWatch(input.browserId, watchId, tick)
          }
          return receipt
        }
        finally { input.signal.removeEventListener('abort', cleanup); input.resume() }
      }
      if (command === 'credentials.request') {
        if (grants.size >= 4) throw new Error('本次工具请求凭据过于频繁，请核对登录结果')
        const document = await currentDocument(args.document)
        const origin = new URL(document.url).origin
        input.pause()
        let receipt: Awaited<ReturnType<typeof requestChatLogin>>
        try {
          receipt = await requestChatLogin(input.ctx.parentSessionId || input.ctx.sessionId, input.browserId, input.signal, {
            expectedOrigin: origin, replacingRejectedCredentials: args.replaceRejected === true,
            targetDocument: { host: input.host, document },
          })
        } finally { input.resume() }
        active()
        if (!receipt.ok) return receipt
        await currentDocument(document)
        const id = crypto.randomUUID()
        grants.set(id, { document, references: receipt.references, fields: new Set() })
        return { ok: true, credential_id: id }
      }
      if (command === 'credentials.fill') {
        const grant = grants.get(String(args.credential_id))
        const field = String(args.field)
        if (!grant || !['account', 'password'].includes(field) || !sameBrowserDocument(grant.document, documentRecord(args.document))) {
          throw new Error('凭据授权与当前文档不匹配')
        }
        if (grant.fields.has(field)) throw new Error('该凭据已发出填写操作，请先核对页面，不能直接重放')
        await currentDocument(grant.document)
        input.signal.throwIfAborted()
        grant.fields.add(field)
        return invoke('fill_secret', { document: grant.document, selector: args.selector,
          ...(args.nth === undefined ? {} : { nth: args.nth }), secret_ref: grant.references[field as keyof References] })
      }
      const action = actions[command]
      if (!action) throw new Error('未知的文档宿主操作')
      let receipt
      try { receipt = await invoke(action, args) }
      catch (error) {
        active()
        // 只读查询遇到真实的文档切换时返回明确回执，让仓库重新观察；绝不重放填写或点击。
        // WebView2 may report the isolated world's URL guard as a script exception.
        // Only translate it when the native frame tree confirms the original document is gone.
        if (['document.query', 'document.frames', 'document.compare'].includes(command)
          && /文档已更换|Runtime\.evaluate: script_exception/.test(String(error))) {
          const expected = documentRecord(args.document)
          const fresh = await browserDocuments(input.browserId, input.host)
          active()
          if (!fresh.documents.some(row => sameBrowserDocument(row, expected))) {
            return { ok: false, reason: 'document_changed', error: '查询期间文档已更换，请重新读取文档列表' }
          }
        }
        throw error
      }
      active()
      if (receipt.dispatched === false && receipt.reason === 'verification_required') {
        throw new Error('网页操作未执行。请在原标签核对上次操作，若有未确认的操作请用 browser_verify_operation 核实，不能据此判断列表为空。')
      }
      if (command.startsWith('media.') && receipt.ok !== false) {
        const key = JSON.stringify([args.document, args.selector, args.nth])
        if (!mediaSamples.has(key) && mediaSamples.size >= 4) mediaSamples.delete(mediaSamples.keys().next().value!)
        mediaSamples.set(key, receipt)
      }
      return receipt
    },
  }
}
