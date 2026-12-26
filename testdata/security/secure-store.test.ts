// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
const bridge = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke: bridge }))
beforeEach(() => { vi.resetModules(); bridge.mockReset(); localStorage.clear(); Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true }) })
afterEach(() => { vi.unstubAllGlobals(); Reflect.deleteProperty(window, '__TAURI_INTERNALS__') })
describe('encrypted document bridge', () => {
  it('reports an outdated native app instead of incorrectly asking to unlock the keychain', async () => {
    const store = await import('../../src/services/security/secureStore')
    bridge.mockRejectedValue(new Error('Command secure_document_read not found'))
    await expect(store.readSecureDocument('agent_chats')).rejects.toThrow()
    expect(store.secureStorageState.error).toContain('版本不一致')
    expect(store.secureStorageState.error).not.toContain('钥匙串')
    await expect(store.writeSecureDocument('agent_chats', [])).rejects.toThrow('阻止覆盖')
  })
  it('never authorizes during startup or retries; recovery happens only from an explicit action', async () => {
    const store = await import('../../src/services/security/secureStore')
    bridge.mockRejectedValue(new Error('SECURE_STORAGE_AUTHORIZATION_REQUIRED'))
    await expect(store.readSecureDocument('agent_chats')).rejects.toThrow('AUTHORIZATION_REQUIRED')
    await expect(store.readSecureDocument('model_settings')).rejects.toThrow('AUTHORIZATION_REQUIRED')
    expect(store.secureStorageState.requiresAuthorization).toBe(true)
    await expect(store.writeSecureDocument('agent_chats', [])).rejects.toThrow('阻止覆盖')
    expect(store.secureStorageState.requiresAuthorization).toBe(true)
    expect(bridge.mock.calls.some(([name]) => name === 'secure_storage_authorize')).toBe(false)
    bridge.mockResolvedValueOnce(undefined)
    expect(await store.authorizeSecureStorage()).toBe(true)
    expect(bridge).toHaveBeenLastCalledWith('secure_storage_authorize')
  })
  it('removes a plaintext legacy copy only after native storage acknowledges it', async () => {
    const store = await import('../../src/services/security/secureStore')
    localStorage.setItem('legacy-accounts', JSON.stringify({ password: 'synthetic-password' }))
    bridge.mockRejectedValueOnce(new Error('locked'))
    await expect(store.readSecureDocument('site_accounts', 'legacy-accounts')).rejects.toThrow('locked')
    expect(localStorage.getItem('legacy-accounts')).toContain('synthetic-password')
    bridge.mockResolvedValueOnce({ password: '{{secret:site/example.test/password}}' })
    expect(await store.readSecureDocument('site_accounts', 'legacy-accounts')).toEqual({ password: '{{secret:site/example.test/password}}' })
    expect(localStorage.getItem('legacy-accounts')).toBeNull()
    expect(bridge.mock.calls.at(-1)?.[0]).toBe('secure_document_read')
  })
  it('queues immutable native snapshots and never mirrors their plaintext to localStorage', async () => {
    const store = await import('../../src/services/security/secureStore')
    bridge.mockImplementation(async (_name, args) => args.value)
    const value = { content: 'not-yet-identified-credential' }
    const first = store.writeSecureDocument('agent_chats', value)
    value.content = 'later-message'
    const second = store.writeSecureDocument('agent_chats', value)
    expect(await first).toEqual({ content: 'not-yet-identified-credential' })
    expect(await second).toEqual({ content: 'later-message' })
    expect(localStorage.length).toBe(0)
  })
  it('waits for checkpoint persistence without retaining the full IPC response and propagates errors', async () => {
    const store = await import('../../src/services/security/secureStore')
    const value = { content: 'first' }
    bridge.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(null)
    const first = store.writeSecureDocument('agent_chats', value, { ackOnly: true })
    value.content = 'second'
    const second = store.writeSecureDocument('agent_chats', value, { ackOnly: true })
    await expect(first).resolves.toBeUndefined()
    expect(bridge).toHaveBeenNthCalledWith(1, 'secure_document_write', { name: 'agent_chats_with_images', value: { content: 'first' }, ackOnly: true })
    await expect(second).rejects.toThrow('disk full')
    expect(store.secureStorageState.error).toBeTruthy()
    await store.writeSecureDocument('agent_chats', value, { ackOnly: true })
    expect(store.secureStorageState.error).toBe('')
  })
  it('仅复用最近一次成功提交的完整会话，支持重排、删除、原地改动与新增图片', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const { writeSecureDocument } = await import('../../src/services/security/secureStore')
    const a = { id: 'a', updatedAt: 1, messages: [{ steps: [{ result: 'before' }] }] }
    const b = { id: 'b' }
    const save = (rows: unknown[], images?: Record<string, string>) =>
      writeSecureDocument('agent_chats', rows, { ackOnly: true }, images)
    bridge.mockResolvedValueOnce({ chatRevision: 'v1' }).mockResolvedValueOnce({ chatRevision: 'v2' })
      .mockResolvedValueOnce({ chatRevision: 'v3' })
    const initial = save([a, b, { id: 'obsolete' }])
    a.messages[0].steps[0].result = 'after'
    const second = save([b, a], { img: 'data:image/png;base64,YQ==' })
    await Promise.all([initial, second])
    expect(bridge.mock.calls[0][1].value[0].messages[0].steps[0].result).toBe('before')
    expect(bridge.mock.calls[1][1].value).toEqual({
      chatBase: 'v1', rows: [1, a], images: { img: 'data:image/png;base64,YQ==' },
    })
    await save([a, b])
    expect(bridge.mock.calls[2][1].value).toEqual({ chatBase: 'v2', rows: [1, 0] })
  })
  it('增量过期时用入队时的原始快照和图片重发，同一历史行只能被引用一次', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const { writeSecureDocument } = await import('../../src/services/security/secureStore')
    const history = { id:'history', messages:[{ content:'x'.repeat(20_000) }] }
    const draft = { id:'draft', messages:[{ content:'before' }] }
    const image = 'data:image/png;base64,YQ=='
    const images = { img:image }
    bridge.mockResolvedValueOnce({ chatRevision:'v1' }).mockRejectedValueOnce('CHAT_SNAPSHOT_STALE')
      .mockResolvedValueOnce({ chatRevision:'v2' })
    await writeSecureDocument('agent_chats', [history], { ackOnly:true })
    const saving = writeSecureDocument('agent_chats', [history, history, draft], { ackOnly:true }, images)
    draft.messages[0].content = 'after'
    images.img = 'edited'
    await saving
    const original = { id:'draft', messages:[{ content:'before' }] }
    expect(bridge.mock.calls[1][1].value).toEqual({ chatBase:'v1', rows:[0, history, original], images:{ img:image } })
    expect(bridge.mock.calls[2][1].value).toEqual({ sessions:[history, history, original], images:{ img:image } })
  })
  it('非对象行不能作为增量引用，仍按原 JSON 数组语义交给原生端检验', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const { writeSecureDocument } = await import('../../src/services/security/secureStore')
    bridge.mockResolvedValue({ chatRevision:'v1' })
    const row = { id:'a' }
    await writeSecureDocument('agent_chats', [row], { ackOnly:true })
    await writeSecureDocument('agent_chats', [row, 0, undefined, null], { ackOnly:true })
    expect(bridge.mock.calls[1][1].value).toEqual([row, 0, null, null])
  })
  it('落盘失败不重试、不移动版本，只有已失效的快照才重发全量', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const store = await import('../../src/services/security/secureStore')
    const rows = [{ id: 'stable' }, { id: 'new' }]
    const save = () => store.writeSecureDocument('agent_chats', rows, { ackOnly: true })
    bridge.mockResolvedValueOnce({ chatRevision: 'v1' }).mockRejectedValueOnce('disk full')
      .mockRejectedValueOnce('CHAT_SNAPSHOT_STALE').mockResolvedValueOnce({ chatRevision: 'v2' })
    await save()
    rows[1].id = 'changed'
    await expect(save()).rejects.toThrow('修改尚未保存')
    expect(bridge).toHaveBeenCalledTimes(2)
    expect(store.secureStorageState.error).toBeTruthy()
    await save()
    for (const index of [1, 2]) expect(bridge.mock.calls[index][1].value)
      .toEqual({ chatBase: 'v1', rows: [0, { id: 'changed' }] })
    expect(bridge.mock.calls[3][1].value).toEqual(rows)
    expect(store.secureStorageState.error).toBe('')
  })
  it('旧客户端未确认版本时仍然发送完整对话', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const { writeSecureDocument } = await import('../../src/services/security/secureStore')
    const rows = [{ id: 'a' }]
    bridge.mockResolvedValue(null)
    for (let i = 0; i < 2; i++) await writeSecureDocument('agent_chats', rows, { ackOnly: true })
    expect(bridge.mock.calls.map(([, args]) => args.value)).toEqual([rows, rows])
  })
  it('会话指纹不可用时仍然完整写入，原生保存错误照常抛出', async () => {
    vi.stubGlobal('crypto', { subtle: { digest: vi.fn().mockRejectedValue(new Error('unsupported')) } })
    const { writeSecureDocument } = await import('../../src/services/security/secureStore')
    const rows = [{ id: 'unchanged' }]
    bridge.mockResolvedValueOnce({ chatRevision: 'v1' }).mockRejectedValueOnce('disk full')
    await writeSecureDocument('agent_chats', rows, { ackOnly: true })
    await expect(writeSecureDocument('agent_chats', rows, { ackOnly: true })).rejects.toThrow('修改尚未保存')
    expect(bridge.mock.calls.map(([, args]) => args.value)).toEqual([rows, rows])
  })
  it('图片只随首次提交加密，后续检查点只发送引用', async () => {
    const store = await import('../../src/services/security/secureStore')
    const images = { img: 'data:image/png;base64,YQ==' }
    const sessions = [{ messages: [{ attachments: [{ imageRef: { id: 'img' } }] }] }]
    const first = store.writeSecureDocument('agent_chats', sessions, images)
    images.img = 'changed'
    await first
    expect(bridge).toHaveBeenCalledWith('secure_document_write', {
      name: 'agent_chats_with_images', value: { sessions, images: { img: 'data:image/png;base64,YQ==' } },
    })
    await store.writeSecureDocument('agent_chats', sessions)
    expect(bridge).toHaveBeenLastCalledWith('secure_document_write', { name: 'agent_chats_with_images', value: sessions })
    await store.readSecureDocument('agent_chats')
    expect(bridge).toHaveBeenLastCalledWith('secure_document_read', { name: 'agent_chats_with_images', legacy: null })
  })
  it('旧版原生端拒绝带图写入时提示重启，未知的会话格式不会被覆盖', async () => {
    const store = await import('../../src/services/security/secureStore')
    bridge.mockRejectedValueOnce('无效的存储名称')
    await expect(store.writeSecureDocument('agent_chats', [], { img: 'data:image/png;base64,YQ==' })).rejects.toThrow()
    expect(store.secureStorageState.error).toContain('版本不一致')
    bridge.mockRejectedValueOnce('无效的存储名称')
    await expect(store.readSecureDocument('agent_chats')).rejects.toThrow('VERSION_MISMATCH')
    await expect(store.writeSecureDocument('agent_chats', [{ attachments: [{ imageRef: { id: 'img' } }] }])).rejects.toThrow('阻止覆盖')
    bridge.mockResolvedValueOnce({ sessions: [] })
    await expect(store.readSecureDocument('agent_chats')).rejects.toThrow('会话存储格式无效')
    await expect(store.writeSecureDocument('agent_chats', [])).rejects.toThrow('阻止覆盖')
    expect(bridge).toHaveBeenCalledTimes(3)
  })
  it('浏览器预览在内存还原图片，删除全部引用后清理数据', async () => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
    const store = await import('../../src/services/security/secureStore')
    const images = { img: 'data:image/png;base64,YQ==' }
    const sessions = [{ messages: [{ attachments: [{ imageRef: { id: 'img' } }] }] }]
    await store.writeSecureDocument('agent_chats', sessions, images)
    await store.writeSecureDocument('agent_chats', sessions)
    expect(JSON.stringify(await store.readSecureDocument('agent_chats'))).toContain(images.img)
    await store.writeSecureDocument('agent_chats', [])
    await store.writeSecureDocument('agent_chats', sessions)
    expect(JSON.stringify(await store.readSecureDocument('agent_chats'))).not.toContain(images.img)
    expect(localStorage.length).toBe(0)
    expect(bridge).not.toHaveBeenCalled()
  })
  it('uses session-only memory in browser previews rather than a plaintext fallback', async () => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
    const store = await import('../../src/services/security/secureStore')
    await store.writeSecureDocument('model_settings', { apiKey: 'preview-key' })
    expect(await store.readSecureDocument('model_settings')).toEqual({ apiKey: 'preview-key' })
    expect(localStorage.length).toBe(0)
    expect(bridge).not.toHaveBeenCalled()
  })
  it('blocks overwriting unread history and retains its error when another document succeeds', async () => {
    const store = await import('../../src/services/security/secureStore')
    bridge.mockRejectedValueOnce(new Error('locked'))
    await expect(store.readSecureDocument('agent_chats')).rejects.toThrow('locked')
    bridge.mockResolvedValueOnce({})
    await store.readSecureDocument('app_settings')
    expect(store.secureStorageState.error).toBeTruthy()
    await expect(store.writeSecureDocument('agent_chats', [])).rejects.toThrow('阻止覆盖')
    expect(bridge.mock.calls.some(([name]) => name === 'secure_document_write')).toBe(false)
    bridge.mockResolvedValueOnce([{ content: 'preserved' }])
    await store.readSecureDocument('agent_chats')
    expect(store.secureStorageState.error).toBe('')
  })
})
