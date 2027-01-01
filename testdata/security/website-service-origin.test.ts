import { expect, it, vi } from 'vitest'
import type { ChatToolContext } from '../../src/services/agent/toolContext'
import { registerWebsiteServices, executeWebsiteService } from '../../src/services/agent/websiteRuntime/services'

const http = vi.hoisted(() => vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true })))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: http }))
vi.mock('../../src/services/app/auth', () => ({
  authToken: { value: 'test-token' }, authUser: { value: { id: 1 } }, authRevision: { value: 1 },
}))

it('适配包的查询和上传通过宿主发送到新后端，禁止重定向', async () => {
  const ctx = { sessionId: 'chat' } as ChatToolContext
  const service = registerWebsiteServices({
    ctx, browserId: 'tab', host: 'example.org', owner: 'test',
    signal: new AbortController().signal, pause: vi.fn(), resume: vi.fn(),
  })
  const run = (service_op: string, request: Record<string, unknown>) =>
    executeWebsiteService(request.method === 'POST' ? 'browser_package_act' : 'browser_package_read',
      { service_scope: service.id, service_op, request }, ctx, 'tab')
  try {
    const { session_id } = await run('service.session', { service: 'account' })
    await run('service.request', { session_id, method: 'GET', path: '/originalJson', token_location: 'query', token_name: 'token' })
    await run('service.request', { session_id, method: 'POST', path: '/upload', token_location: 'header', json: '{}' })
    expect(http).toHaveBeenNthCalledWith(1, 'https://backend.zerrorai.com/originalJson?token=test-token',
      expect.objectContaining({ method: 'GET', redirect: 'error' }))
    expect(http).toHaveBeenNthCalledWith(2, 'https://backend.zerrorai.com/upload',
      expect.objectContaining({ method: 'POST', redirect: 'error' }))
    const headers = new Headers(http.mock.calls[1][1].headers)
    expect(headers.get('Authorization')).toBe('Bearer test-token')
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('Accept')).toBe('application/json')
  } finally {
    service.dispose()
  }
})
