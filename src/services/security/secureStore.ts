import { reactive } from 'vue'
import { invoke } from '@tauri-apps/api/core'

export const secureStorageState = reactive({ error: '', requiresAuthorization: false, authorizing: false })
export const isNativeSecureStore = () => typeof window !== 'undefined'
  && Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__)
export const isSecretReference = (value: unknown): value is string => typeof value === 'string' && /^\{\{secret:[^{}]+\}\}$/.test(value)
const volatile = new Map<string, unknown>()
const volatileImages = new Map<string, string>()
const queues = new Map<string, Promise<unknown>>()
const failures = new Map<string, unknown>()
const unread = new Set<string>()
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const refreshError = () => {
  secureStorageState.requiresAuthorization = [...failures.values()].some(error => String(error).includes('SECURE_STORAGE_AUTHORIZATION_REQUIRED'))
  const needsSigning = [...failures.values()].some(error => String(error).includes('SECURE_STORAGE_SIGNING_REQUIRED'))
  const missingCommand = [...failures.values()].some(error => /command\s+secure_[\w]+.*not found|SECURE_STORAGE_VERSION_MISMATCH/i.test(String(error)))
  secureStorageState.error = missingCommand
    ? '软件界面与程序版本不一致，请通过开发启动命令重新启动软件。现有数据已保留。'
    : needsSigning
    ? '开发程序签名需要更新，请通过开发启动命令重新启动软件。现有数据已保留。'
    : secureStorageState.requiresAuthorization
    ? '旧版安全存储的授权需要更新。点击恢复授权后重新加载；现有数据已保留。'
    : failures.size ? '安全存储暂不可用，修改尚未保存。请重试，现有数据已保留。' : ''
}
const report = (error: unknown, name: string, preserveCause = false) => {
  if (!preserveCause || !failures.has(name)) failures.set(name, error)
  refreshError()
  return error instanceof Error ? error : new Error(secureStorageState.error)
}
// 只保留已成功提交的会话指纹，不缓存明文。原生端给出版本后才发增量，
// 旧版原生端不返回版本，继续走原来的整份写入。
let chatBase: { revision: string; rows: Map<string, number> } | undefined
const chatFingerprints = async (serialized: string[]) => {
  if (!globalThis.crypto?.subtle || !serialized.every(row => row.startsWith('{'))) return
  // 比较实际送往原生端的完整内容，不能依赖 updatedAt，工具进度可能原地变化。
  const encoder = new TextEncoder()
  return Promise.all(serialized.map(async row => {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(row))
    return String.fromCharCode(...new Uint8Array(digest))
  }))
}
const writeChatSnapshot = async (serialized: string[], images?: Record<string, string>) => {
  const send = (value: unknown) => invokeDocument<{ chatRevision?: string } | null>(
    'secure_document_write', 'agent_chats', { value, ackOnly: true },
  )
  const full = () => {
    const sessions = serialized.map(row => JSON.parse(row))
    return send(images ? { sessions, images } : sessions)
  }
  // 指纹仅用于复用，WebView 不支持时仍由原生端完整脱敏和加密。
  const keys = await chatFingerprints(serialized).catch(() => undefined)
  if (!keys) {
    chatBase = undefined
    await full()
    return
  }
  const seen = new Set<number>()
  const indices = keys.map(key => {
    const index = chatBase?.rows.get(key)
    if (index == null || seen.has(index)) return
    seen.add(index)
    return index
  })
  let receipt
  if (chatBase && seen.size) {
    const rows = indices.map((index, i) => index ?? JSON.parse(serialized[i]))
    try {
      receipt = await send({ chatBase: chatBase.revision, rows, ...(images && { images }) })
    } catch (error) {
      // 凭据变化使上次脱敏失效。原生端在处理任何附件或写盘前拒绝旧版本。
      if (String(error) !== 'CHAT_SNAPSHOT_STALE') throw error
      chatBase = undefined
      receipt = await full()
    }
  } else receipt = await full()
  chatBase = receipt?.chatRevision
    ? { revision: receipt.chatRevision, rows: new Map(keys.map((key, i) => [key, i])) }
    : undefined
}

// 读写会话都使用新版 IPC 名称。热更新遇到旧版原生端时，即使只有图片引用也禁止覆盖。
const invokeDocument = async <T>(command: 'secure_document_read' | 'secure_document_write', name: string, args: Record<string, unknown>) => {
  const nativeName = name === 'agent_chats' ? 'agent_chats_with_images' : name
  try {
    return await invoke<T>(command, { name: nativeName, ...args })
  } catch (error) {
    if (nativeName !== name && String(error).includes('无效的存储名称')) throw new Error('SECURE_STORAGE_VERSION_MISMATCH')
    throw error
  }
}
export const readSecureDocument = async <T>(name: string, legacyKey?: string): Promise<T | null> => {
  let legacy: unknown = null
  try { const raw = legacyKey && localStorage.getItem(legacyKey); if (raw) legacy = JSON.parse(raw) } catch (error) { unread.add(name); throw report(error, name) }
  try {
    const value = isNativeSecureStore()
      ? await invokeDocument<T | null>('secure_document_read', name, { legacy })
      : (volatile.has(name) ? clone(volatile.get(name)) : legacy) as T | null
    if (name === 'agent_chats' && value != null && !Array.isArray(value)) throw new Error('会话存储格式无效')
    // Ordinary browser previews have session-only storage, never a plaintext fallback.
    if (!isNativeSecureStore() && value != null) volatile.set(name, clone(value))
    if (isNativeSecureStore() && legacyKey && legacy != null && value != null) localStorage.removeItem(legacyKey)
    unread.delete(name); failures.delete(name); refreshError()
    return value
  } catch (error) { unread.add(name); throw report(error, name) }
}
const hydratePreviewImages = (name: string, snapshot: unknown, chatImages?: Record<string, string>) => {
  // 浏览器预览只用内存，和原生端一样还原仍被引用的附件。
  if (name === 'agent_chats' && Array.isArray(snapshot)) {
    const retained = new Set<string>()
    for (const session of snapshot) {
      for (const row of [session, ...(session.messages || [])]) {
        for (const item of row.attachments || []) {
          const id = item.imageRef?.id
          if (!id) continue
          if (chatImages?.[id]) volatileImages.set(id, chatImages[id])
          item.imageUrl = volatileImages.get(id)
          retained.add(id)
        }
      }
    }
    for (const id of volatileImages.keys()) if (!retained.has(id)) volatileImages.delete(id)
  }
}

export function writeSecureDocument<T>(name: string, value: T, chatImages?: Record<string, string>): Promise<T>
export function writeSecureDocument<T>(name: 'agent_chats' | 'website_workflows', value: T, options: { ackOnly: true }, chatImages?: Record<string, string>): Promise<void>
export function writeSecureDocument<T>(name: string, value: T, arg?: Record<string, string> | { ackOnly: true }, chatImages?: Record<string, string>): Promise<T | void> {
  const ackOnly = arg?.ackOnly === true
  // 入队前同步固定每条会话。相同的字节直接用于指纹，增量命中时无需
  // 将整份历史反序列化再序列化。队列外仍然只保留成功保存的指纹。
  const serialized = name === 'agent_chats' && ackOnly && isNativeSecureStore() && Array.isArray(value)
    ? Array.from(value, row => JSON.stringify(row) ?? 'null') : undefined
  const snapshot = serialized ? undefined : clone(value)
  const newImages = ackOnly ? chatImages : arg as Record<string, string> | undefined
  const images = newImages && { ...newImages }
  const pending = (queues.get(name) || Promise.resolve()).catch(() => undefined).then(async () => {
    try {
      if (unread.has(name)) throw new Error('原存储尚未成功读取，已阻止覆盖。请解锁后重新加载。')
      let saved: T | undefined
      if (serialized) {
        await writeChatSnapshot(serialized, images)
      } else if (isNativeSecureStore()) {
        if (name === 'agent_chats') chatBase = undefined
        const payload = name === 'agent_chats' && images ? { sessions: snapshot, images } : snapshot
        saved = await invokeDocument<T>('secure_document_write', name, { value: payload, ...(ackOnly ? { ackOnly } : {}) })
      } else {
        hydratePreviewImages(name, snapshot, images)
        volatile.set(name, snapshot)
        if (!ackOnly) saved = clone(snapshot)
      }
      failures.delete(name); refreshError()
      if (!ackOnly) return saved
    } catch (error) { throw report(error, name, unread.has(name)) }
  })
  queues.set(name, pending)
  return pending
}
export const redactNative = async <T>(value: T, options?: { unboundSiteCredentials?: boolean }): Promise<T> => isNativeSecureStore()
  ? invoke<T>('secure_redact', { value: clone(value), ...(options?.unboundSiteCredentials ? { unboundSiteCredentials: true } : {}) }) : value

/** Only the explicit recovery button calls this; startup and Agent calls never do. */
export const authorizeSecureStorage = async () => {
  if (secureStorageState.authorizing) return false
  secureStorageState.authorizing = true
  try {
    await invoke('secure_storage_authorize')
    return true
  } catch (error) {
    // A cancelled migration must keep the unread-data guard and original records.
    report(error, 'authorization')
    return false
  } finally { secureStorageState.authorizing = false }
}

let cleaning: Promise<unknown> | undefined
export const cleanupLegacySecrets = () => {
  if (!isNativeSecureStore()) return Promise.resolve()
  if (!cleaning) cleaning = (async () => {
    const archives: Record<string, unknown> = {}
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!
      if (key.startsWith('zerror-site-accounts-')) archives[key] = localStorage.getItem(key)
    }
    if (Object.keys(archives).length) {
      await invoke('secure_archive_legacy', { values: archives })
      Object.keys(archives).forEach(key => localStorage.removeItem(key))
    }
    await invoke('secure_cleanup_legacy')
  })().then(() => { failures.delete('migration'); refreshError() }).catch(error => { cleaning = undefined; throw report(error, 'migration') })
  return cleaning
}
