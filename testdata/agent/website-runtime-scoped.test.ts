import { beforeEach, describe, expect, it, vi } from 'vitest'
const api = vi.hoisted(() => ({ documents: [] as any[], login: vi.fn(), native: vi.fn() }))
vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), Channel: class {}, invoke: api.native,
}))
vi.mock('../../src/services/agent/chatLogin', () => ({ requestChatLogin: api.login }))
vi.mock('../../src/services/browser/documents', async original => ({
  ...await original<typeof import('../../src/services/browser/documents')>(), browserDocuments: async () => ({ documents: api.documents }),
}))
import { scopedWebsiteHost } from '../../src/services/agent/websiteRuntime/scopedHost'
import { nativeWatchFor, startNativeWatch, stopNativeWatch } from '../../src/services/browser/videoWatch'
const document = { frameId: 'form', loaderId: 'one', url: 'https://academy.example/login' }
const references = { account: '{{secret:site/academy.example/account}}', password: '{{secret:site/academy.example/password}}' }
const makeHost = () => {
  const abort = new AbortController(), invoke = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ ok: true, filled: true }))
  const pause = vi.fn(), resume = vi.fn()
  const host = scopedWebsiteHost({ host: 'academy.example', browserId: 'tab', signal: abort.signal, pause, resume,
    ctx: { sessionId: 'chat', invokeHostTool: invoke } as any })
  return { ...host, abort, invoke, pause, resume }
}
beforeEach(() => { vi.clearAllMocks(); api.documents = [document]; api.login.mockResolvedValue({ ok: true, references }) })
describe('隔离凭据及文档宿主', () => {
  it('网站包等待 199 秒视频只需 49 次进度校准，完成事件立即释放监控', async () => {
    vi.useFakeTimers()
    const host = makeHost()
    const start = Date.now()
    let finish!: (receipt: any) => void
    const sample = () => ({ ok: true, filled: true, current: (Date.now() - start) / 1000, duration: 199, paused: false, ended: false })
    host.invoke.mockImplementation(async (_name, args) => args.action === 'media_wait'
      ? new Promise(resolve => { finish = resolve }) : sample())
    try {
      const target = { document, selector: 'video' }
      await host.execute('media.read', target)
      const wait = () => host.execute('media.wait', { ...target, until: 'ended', timeoutMs: 30000 })
      for (let i = 0; i < 6; i++) {
        const chunk = wait()
        if (!i) expect(host.invoke).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(30000)
        finish({ ...sample(), event: 'timeout' })
        await chunk
        expect(nativeWatchFor('tab')?.ended).toBe(false)
      }
      const pending = wait()
      await vi.advanceTimersByTimeAsync(19000)
      expect(host.invoke.mock.calls.filter(([, args]) => args.action === 'media_read')).toHaveLength(50)
      expect(nativeWatchFor('tab')).toMatchObject({ current: 199, ended: false })
      finish({ ...sample(), event: 'ended', ended: true })
      await pending
      expect(nativeWatchFor('tab')).toMatchObject({ current: 199, status: 'done', ended: true })
      expect(vi.getTimerCount()).toBe(0)
    } finally { host.dispose(); vi.useRealTimers() }
  })

  it('前一个网站包的迟到结束事件不能结束同一标签的新视频', async () => {
    vi.useFakeTimers()
    const host = makeHost()
    let finish!: (receipt: any) => void
    host.invoke.mockImplementation(async (_name, args) => args.action === 'media_wait'
      ? new Promise(resolve => { finish = resolve }) : { ok: true, filled: true, current: 2, duration: 8 })
    try {
      await host.execute('media.read', { document, selector: 'video' })
      const pending = host.execute('media.wait', { document, selector: 'video', until: 'ended', timeoutMs: 30000 })
      startNativeWatch('tab', 'replacement', { current: 1, duration: 30 }, { handledByTool: true, readTick: async () => null })
      finish({ ok: true, event: 'ended', current: 8, duration: 8, ended: true })
      await pending
      host.dispose()
      expect(nativeWatchFor('tab')).toMatchObject({ sessionId: 'replacement', ended: false, duration: 30 })
    } finally { stopNativeWatch('tab'); vi.useRealTimers() }
  })

  it('宿主要求核对上次操作时保留恢复方式，不让沙箱把原因改成脚本失败', async () => {
    const host = makeHost()
    host.invoke.mockResolvedValueOnce({ ok: false, dispatched: false, reason: 'verification_required' })
    await expect(host.execute('document.click', { document, selector: 'button' })).rejects.toThrow('browser_verify_operation')
    expect(host.invoke).toHaveBeenCalledTimes(1)
  })

  it('跳转期间只读查询返回文档变更回执，动作与其他错误仍然失败', async () => {
    const host = makeHost()
    host.invoke.mockImplementation(async () => { api.documents = [{ ...document, loaderId: 'two' }]; throw new Error('页面文档已更换，请重新读取后操作') })
    expect(await host.execute('document.query', { document, selector: 'a' })).toMatchObject({ ok: false, reason: 'document_changed' })
    await expect(host.execute('document.click', { document, selector: 'button' })).rejects.toThrow('文档已更换')
    host.invoke.mockRejectedValueOnce(new Error('授权校验失败'))
    await expect(host.execute('document.query', { document, selector: 'a' })).rejects.toThrow('授权校验失败')
    api.documents = [document]
    host.invoke.mockRejectedValueOnce(new Error('页面文档已更换'))
    await expect(host.execute('document.query', { document, selector: 'a' })).rejects.toThrow('文档已更换')
    host.dispose()
  })
  it('WebView2 查询异常只在文档已变更时转成可重新观察的回执', async () => {
    const host = makeHost()
    host.invoke.mockRejectedValue(new Error('浏览器文档操作失败 [Runtime.evaluate: script_exception @2:46]'))
    const target = { document, selector: 'a' }
    for (const command of ['document.query', 'document.frames', 'document.compare'] as const) {
      api.documents = [document]
      await expect(host.execute(command, target)).rejects.toThrow('script_exception')
      api.documents = [{ ...document, url: 'https://academy.example/course' }]
      expect(await host.execute(command, target)).toMatchObject({ ok: false, reason: 'document_changed' })
    }
    await expect(host.execute('document.click', target)).rejects.toThrow('script_exception')
    await expect(host.execute('document.fill', target)).rejects.toThrow('script_exception')
    host.dispose()
  })
  it('脚本只收到临时授权号，真实填写仍经过宿主工具和原生凭据接口', async () => {
    const host = makeHost()
    const receipt = await host.execute('credentials.request', { document, replaceRejected: true })
    expect(receipt).toMatchObject({ ok: true, credential_id: expect.any(String) })
    expect(JSON.stringify(receipt)).not.toContain('secret:')
    expect(api.login).toHaveBeenCalledWith('chat', 'tab', host.abort.signal, {
      expectedOrigin: 'https://academy.example', replacingRejectedCredentials: true,
      targetDocument: { host: 'academy.example', document },
    })
    const args = { document, selector: '#password', credential_id: receipt.credential_id, field: 'password' }
    await host.execute('credentials.fill', args)
    expect(host.invoke).toHaveBeenCalledExactlyOnceWith('browser_package_act', {
      host: 'academy.example', action: 'fill_secret', document, selector: '#password', secret_ref: references.password,
    })
    await expect(host.execute('credentials.fill', args)).rejects.toThrow('不能直接重放')
    expect(host.pause).toHaveBeenCalledOnce(); expect(host.resume).toHaveBeenCalledOnce()
  })
  it('同网址的新文档、伪造授权、用户取消及实例结束均不能继续填写', async () => {
    const host = makeHost()
    const receipt = await host.execute('credentials.request', { document })
    const args = { document, selector: '#account', credential_id: receipt.credential_id, field: 'account' }
    await expect(host.execute('credentials.fill', { ...args, credential_id: 'forged' })).rejects.toThrow('不匹配')
    api.documents = [{ ...document, loaderId: 'two' }]
    await expect(host.execute('credentials.fill', args)).rejects.toThrow('文档已更换')
    api.documents = [document]; host.dispose()
    await expect(host.execute('credentials.fill', args)).rejects.toThrow('已释放')
    api.login.mockResolvedValueOnce({ ok: false, denied: true, error: '用户取消' })
    const next = makeHost()
    expect(await next.execute('credentials.request', { document })).toMatchObject({ ok: false, denied: true })
    next.dispose()
    expect(host.invoke).not.toHaveBeenCalled()
  })
  it('媒体等待采用私有事件标识，取消时清理同一订阅', async () => {
    const host = makeHost()
    let finish!: (value: any) => void
    host.invoke.mockImplementation(async (_name, args) => args.action === 'media_wait' ? new Promise(resolve => { finish = resolve }) : { ok: true, filled: true })
    const pending = host.execute('media.wait', { document, selector: 'video', until: 'ended', timeoutMs: 30000 })
    expect(host.invoke.mock.calls[0][1]).toMatchObject({ action: 'media_wait', wait_id: expect.any(String) })
    host.abort.abort()
    const wait = host.invoke.mock.calls[0][1]
    expect(host.invoke.mock.calls[1][1]).toMatchObject({ action: 'media_cancel', wait_id: wait.wait_id })
    finish({ ok: true, event: 'cancelled' }); await pending
    expect(host.pause).toHaveBeenCalledOnce(); expect(host.resume).toHaveBeenCalledOnce()
  })
  it('对话转写单独缓存，重复使用前仍核实当前播放器', async () => {
    const host = makeHost()
    const args = { document, selector: 'audio', sources: ['https://media.academy.example/q.mp3'], language: 'en' }
    api.native.mockResolvedValueOnce(undefined).mockResolvedValueOnce(['hello'])
      .mockResolvedValueOnce(undefined).mockResolvedValueOnce(['[0.0-1.5s S1] hello'])
    await host.execute('media.transcribe', args)
    const dialogue = { ...args, dialogue: true }
    expect(await host.execute('media.transcribe', dialogue)).toEqual({ ok: true, transcripts: ['[0.0-1.5s S1] hello'] })
    expect(api.native).toHaveBeenLastCalledWith('speech_transcribe_media', expect.objectContaining({ dialogue: true }))
    expect(await host.execute('media.transcribe', args)).toEqual({ ok: true, transcripts: ['hello'] })
    expect(api.native).toHaveBeenCalledTimes(4)
    expect(host.invoke).toHaveBeenCalledTimes(7)
    host.dispose()
  })
  it('仅转写已绑定文档的音频，并在同一流程中按原顺序复用素材', async () => {
    const host = makeHost()
    const sources = ['https://media.academy.example/material.mp3', 'https://media.academy.example/question.mp3']
    const args = { document, selector: 'audio', sources, language: 'en' }
    api.native.mockResolvedValueOnce(undefined).mockResolvedValueOnce(['材料', '题干'])
    expect(await host.execute('media.transcribe', args)).toEqual({ ok: true, transcripts: ['材料', '题干'] })
    expect(host.invoke).toHaveBeenCalledTimes(3)
    expect(host.invoke).toHaveBeenNthCalledWith(1, 'browser_package_read', {
      document, selector: 'audio', sources, host: 'academy.example', action: 'media_sources',
    })
    expect(await host.execute('media.transcribe', { ...args, sources: sources.toReversed() })).toEqual({ ok: true, transcripts: ['题干', '材料'] })
    expect(api.native).toHaveBeenCalledTimes(2)
    host.invoke.mockResolvedValueOnce({ ok: false, filled: false })
    expect(await host.execute('media.transcribe', args)).toMatchObject({ ok: false, reason: 'media_changed' })
    expect(api.native).toHaveBeenCalledTimes(2)
  })
})
