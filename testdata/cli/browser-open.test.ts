import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'

const fixture = vi.hoisted(() => ({
  session: { id: 'chat', messages: [] } as unknown as AgentChatSession,
  sessions: { value: [] as AgentChatSession[] },
  listCheckpoints: vi.fn(),
  listTabs: vi.fn(),
  open: vi.fn(),
  ensure: vi.fn(),
  selectChat: vi.fn(), focus: vi.fn(), zoom: vi.fn(),
}))
vi.mock('../../src/services/agent/chatStore', () => ({
  chatStoreReady: Promise.resolve(), liveSession: () => fixture.session, chatAborts: new Map(),
  sessions: fixture.sessions, newChatDraft: { value: null },
  selectChat: fixture.selectChat, activeId: { value: 'chat' }, composerAttachments: { value: [] },
}))
vi.mock('../../src/services/agent/agentBrowser', () => ({
  browserIdsForChat: (session: AgentChatSession) => session.browserIds || [],
  createChatBrowserTab: fixture.open, ensureAgentBrowser: fixture.ensure, retainCliBrowser: vi.fn(),
}))
vi.mock('../../src/services/browser/appBrowser', () => ({ listAppBrowsers: fixture.listTabs, setBrowserZoom: fixture.zoom }))
vi.mock('../../src/services/agent/websiteRuntime/checkpoints', () => ({ websiteCheckpoints: { list: fixture.listCheckpoints } }))

import { browserHandlers } from '../../src/services/cli/handlers/browser'

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ show: vi.fn(), unminimize: vi.fn(), setFocus: fixture.focus }) }))
afterEach(() => { vi.unstubAllGlobals(); delete fixture.session.browserId })

const context = { assertActive: async () => {} }

it('shows only the matching current tab without opening a new browser', async () => {
  const dispatchEvent = vi.fn()
  vi.stubGlobal('window', { dispatchEvent })
  vi.stubGlobal('document', { querySelector: () => null })
  fixture.session.browserId = 'active'
  fixture.listTabs.mockReturnValue([{ id: 'active', zoom: 1 }, { id: 'other' }])
  await expect(browserHandlers['browser.show']({ sessionId:'chat', id:'other' }, context)).rejects.toThrow('不匹配')
  expect(fixture.selectChat).not.toHaveBeenCalled()
  fixture.ensure.mockResolvedValueOnce('active')
  await browserHandlers['browser.show']({ sessionId: 'chat', id: 'active' }, context)
  expect(fixture.ensure).toHaveBeenCalledWith('chat')
  expect(fixture.ensure.mock.invocationCallOrder[0]).toBeLessThan(fixture.zoom.mock.invocationCallOrder[0])
  expect(fixture.selectChat).toHaveBeenCalledWith('chat')
  expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'navigate-tab', detail: 'browser' }))
  expect(fixture.focus).toHaveBeenCalledOnce()
  expect(fixture.zoom).toHaveBeenCalledExactlyOnceWith('active', 1)
  expect(fixture.open).not.toHaveBeenCalled()
})
it('does not zoom or focus a tab switched while the suspended view resumes', async () => {
  vi.stubGlobal('window', { dispatchEvent: vi.fn() })
  fixture.session.browserId = 'active'
  fixture.listTabs.mockReturnValue([{ id: 'active', zoom: 1 }])
  fixture.ensure.mockResolvedValueOnce('different')
  await expect(browserHandlers['browser.show']({ sessionId: 'chat', id: 'active' }, context)).rejects.toThrow('已变化')
  expect(fixture.zoom).not.toHaveBeenCalled()
  expect(fixture.focus).not.toHaveBeenCalled()
})
const original = { sessionId: 'chat', checkpointId: 'checkpoint', url: 'https://learn.example.com/lesson' }

beforeEach(() => {
  vi.clearAllMocks()
  fixture.sessions.value = [fixture.session]
  fixture.listTabs.mockReturnValue([])
  fixture.listCheckpoints.mockResolvedValue([{ id: 'checkpoint', browserId: 'original-tab', installed: { host: 'learn.example.com' } }])
  fixture.open.mockImplementation((_id, input) => input)
})

it('opens the verified site in the original workflow tab identity', async () => {
  await expect(browserHandlers['browser.open'](original, context)).resolves.toMatchObject({
    id: 'original-tab', sessionId: 'chat', url: original.url,
  })
  expect(fixture.listCheckpoints).toHaveBeenCalledWith('chat')
  expect(fixture.open).toHaveBeenCalledWith('chat', { id: 'original-tab', url: original.url })
  expect(fixture.ensure).toHaveBeenCalledWith('chat')
})

it('does not overwrite a live tab or restore it outside the checkpoint site', async () => {
  await expect(browserHandlers['browser.open']({ ...original, url: 'https://other.example.com/lesson' }, context)).rejects.toThrow('授权范围')
  fixture.listTabs.mockReturnValue([{ id: 'original-tab' }])
  await expect(browserHandlers['browser.open'](original, context)).rejects.toThrow('流程标签仍存在')
  expect(fixture.open).not.toHaveBeenCalled()
})
