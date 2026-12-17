import { readSecureDocument, writeSecureDocument, redactNative } from '../../security/secureStore'
import { validateWebsiteValue, websiteToolName, type InstalledWebsiteTool } from './protocol'

export type WorkflowSubmissions = { accountUpdatedAt: number | null; labels: string[] }
export type WebsiteCheckpoint = {
  submissions?: WorkflowSubmissions
  id: string; sessionId: string; browserId: string; name: string; installed: InstalledWebsiteTool
  input: Record<string, unknown>; state: Record<string, unknown>; updatedAt: number
}
type Document = { version: 1; entries: WebsiteCheckpoint[] }
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
const stable = (value: unknown): string => JSON.stringify(value, (_key, row) => row && typeof row === 'object' && !Array.isArray(row)
  ? Object.fromEntries(Object.keys(row).sort().map(key => [key, row[key]])) : row)
export const sameWorkflowInput = (one: unknown, two: unknown) => stable(one) === stable(two)

export function createWebsiteCheckpointStore(io: { read: () => Promise<Document | null>; write: (value: Document) => Promise<unknown> }) {
  let pending: Promise<unknown> = Promise.resolve()
  // 只缓存会话标识，避免历史超过软上限后每次写入都重新加载完整网站工作流。
  let cachedSessionIds: Set<string> | undefined
  const sessionIdsOf = (document: Document) => new Set(document.entries.map(entry => entry.sessionId))
  const read = async (): Promise<Document> => {
    const document = await io.read()
    if (!document) return { version: 1, entries: [] }
    if (document.version !== 1 || !Array.isArray(document.entries) || document.entries.length > 16
      || bytes(document) > 8 * 1024 * 1024) throw new Error('网站流程检查点格式无效，已保留原数据')
    const ids = new Set<string>()
    for (const entry of document.entries) {
      if (!entry || !['id', 'sessionId', 'browserId', 'name'].every(key => typeof entry[key as keyof WebsiteCheckpoint] === 'string')
        || !entry.installed || !entry.state || typeof entry.state !== 'object' || Array.isArray(entry.state)
        || !entry.input || typeof entry.input !== 'object' || Array.isArray(entry.input)
        || bytes(entry.state) > 8192 || bytes(entry.input) > 32768 || !Number.isFinite(entry.updatedAt)
        || ids.has(entry.id)) throw new Error('网站流程检查点内容无效，已保留原数据')
      ids.add(entry.id)
    }
    return document
  }
  const change = (update: (document: Document) => void) => {
    const next = pending.catch(() => undefined).then(async () => {
      const document = await read()
      update(document)
      if (document.entries.length > 16 || bytes(document) > 8 * 1024 * 1024) throw new Error('网站检查点存储已满，请先处理未完成流程')
      await io.write(document)
      cachedSessionIds = sessionIdsOf(document)
    })
    pending = next
    return next
  }
  return {
    sessionIds: async () => {
      await pending.catch(() => undefined)
      if (!cachedSessionIds) {
        const document = await read()
        cachedSessionIds ??= sessionIdsOf(document)
      }
      return new Set(cachedSessionIds)
    },
    list: async (sessionId: string) => { await pending.catch(() => undefined); return (await read()).entries.filter(entry => entry.sessionId === sessionId) },
    setSubmissions: (sessionId: string, id: string, browserId: string, revision: string, grant: WorkflowSubmissions | null) => change(document => {
      const entry = document.entries.find(item => item.id === id && item.sessionId === sessionId)
      if (!entry || entry.installed.revision !== revision || (grant && entry.browserId !== browserId)) {
        throw new Error('网站流程、版本或标签页不匹配')
      }
      if (grant) entry.submissions = grant
      else delete entry.submissions
    }),
    upgrade: (saved: WebsiteCheckpoint, installed: InstalledWebsiteTool, check: () => void, enableOptions: string[] = []) => change(document => {
      const current = document.entries.find(row => row.id === saved.id && row.sessionId === saved.sessionId)
      if (!current || current.updatedAt !== saved.updatedAt || current.browserId !== saved.browserId ||
        current.installed.revision !== saved.installed.revision || current.name !== saved.name ||
        !sameWorkflowInput(current.state, saved.state) || !sameWorkflowInput(current.input, saved.input) ||
        !sameWorkflowInput(current.submissions, saved.submissions)) throw new Error('检查点已变化，请重新核对')
      const old = current.installed
      if (!installed.source || installed.source !== old.source || installed.host !== old.host ||
        installed.siteId !== old.siteId || installed.runtime.apiVersion !== old.runtime.apiVersion ||
        websiteToolName(installed.siteId, installed.tool.name) !== current.name ||
        installed.tool.commands.some(command => !old.tool.commands.includes(command)))
        throw new Error('网站流程来源、工具或宿主能力不兼容')
      const input = { ...current.input }
      const parameters = installed.tool.parameters
      const properties = parameters.properties as Record<string, { type?: string }> | undefined
      for (const key of enableOptions) {
        if (!properties || !Object.hasOwn(properties, key) || properties[key]?.type !== 'boolean'
          || Object.hasOwn(input, key) || Object.hasOwn(Object(old.tool.parameters.properties), key)
          || key in Object.prototype || (Array.isArray(parameters.required) && parameters.required.includes(key)))
          throw new Error('只能启用新版新增的可选布尔参数')
        input[key] = true
      }
      validateWebsiteValue(input, parameters, '原流程参数')
      if (bytes(input) > 32768) throw new Error('流程参数超限')
      check()
      current.input = input
      current.installed = installed
      current.updatedAt = Date.now()
      // A submission grant belongs to the exact original revision. Migration is not authorization.
      delete current.submissions
    }),
    save: (entry: WebsiteCheckpoint) => change(document => {
      if (!entry.state || Array.isArray(entry.state) || typeof entry.state !== 'object'
        || bytes(entry.state) > 8192 || bytes(entry.input) > 32768) throw new Error('网站检查点状态或参数超过限制')
      const index = document.entries.findIndex(item => item.id === entry.id)
      // Only the local CLI can grant this. Never take a grant from a package checkpoint.
      const next = { ...entry }
      delete next.submissions
      if (index < 0) document.entries.push(next)
      else {
        const old = document.entries[index]
        if (old.submissions && old.sessionId === entry.sessionId && old.browserId === entry.browserId &&
          old.name === entry.name && old.installed.revision === entry.installed.revision &&
          old.installed.host === entry.installed.host && old.installed.source === entry.installed.source &&
          old.installed.runtime.bundle.sha256 === entry.installed.runtime.bundle.sha256 &&
          sameWorkflowInput(old.input, entry.input)) next.submissions = old.submissions
        document.entries[index] = next
      }
    }),
    remove: (sessionId: string, id: string) => change(document => { document.entries = document.entries.filter(entry => entry.sessionId !== sessionId || entry.id !== id) }),
    removeHost: (host: string) => change(document => { document.entries = document.entries.filter(entry => entry.installed.host !== host) }),
    removeSession: (sessionId: string) => change(document => { document.entries = document.entries.filter(entry => entry.sessionId !== sessionId) }),
  }
}

export const websiteCheckpoints = createWebsiteCheckpointStore({
  read: () => readSecureDocument<Document>('website_workflows'),
  write: async document => writeSecureDocument('website_workflows', await redactNative(document), { ackOnly: true }),
})
