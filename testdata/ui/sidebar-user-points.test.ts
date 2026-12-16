// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
const state = vi.hoisted(() => ({ user: null as any, loggedIn: null as any, fetch: vi.fn(), login: vi.fn() }))
vi.mock('../../src/services/app/auth', async () => {
  const { ref } = await import('vue')
  state.user = ref(null); state.loggedIn = ref(true)
  return { authUser: state.user, isLoggedIn: state.loggedIn, fetchAuthUser: state.fetch, openLoginDialog: state.login,
    userDisplayName: () => state.user.value?.nickname || '用户', logoutAuth: vi.fn(async () => {}) }
})
vi.mock('@blobatar/vue', () => ({ Blobatar: { render: () => null } }))
vi.mock('@blobatar/vue/gaze', () => ({ useGaze: () => ({ lookAt: vi.fn() }) }))
import SidebarUserEntry from '../../src/views/sidebar/SidebarUserEntry.vue'

let app: App, root: HTMLElement
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve() }
const toggle = async () => { root.querySelector<HTMLButtonElement>('.user-chip')!.click(); await flush() }
beforeEach(() => {
  vi.clearAllMocks()
  state.loggedIn.value = true
  state.user.value = { id: 31415, nickname: '用户1587', status: 'verified', api_call_count: 12345 }
  state.fetch.mockResolvedValue(state.user.value)
  root = document.createElement('div'); document.body.append(root)
  app = createApp({ render: () => h(SidebarUserEntry) }); app.mount(root)
})
afterEach(() => { app.unmount(); root.remove() })

it('用户菜单以积分显示现有余额，打开时刷新并响应最新余额', async () => {
  let finish!: () => void
  state.fetch.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
  await toggle()
  expect(root.querySelector('.user-menu-balance')?.textContent).toBe('积分12,345充值')
  expect(root.querySelector('.user-menu')?.textContent).not.toContain('次数')
  expect(state.fetch).toHaveBeenCalledOnce()
  await toggle(); await toggle()
  expect(state.fetch).toHaveBeenCalledOnce()
  state.user.value = { ...state.user.value, api_call_count: 8765 }; finish(); await flush()
  expect(root.querySelector('.user-menu-balance-value')?.textContent).toBe('8,765')
})

it('刷新失败仍显示已知积分，零积分不会被当作缺失余额', async () => {
  state.user.value.api_call_count = 0
  state.fetch.mockRejectedValue(new Error('network unavailable'))
  await toggle()
  expect(root.querySelector('.user-menu-balance-value')?.textContent).toBe('0')
})

it('尚未获取余额时显示占位，不伪造零积分', async () => {
  state.user.value = { id: 31415, nickname: '用户1587', status: 'verified' }
  await toggle()
  expect(root.querySelector('.user-menu-balance-value')?.textContent).toBe('—')
})

it('未登录时只打开登录入口，不查询积分', async () => {
  state.loggedIn.value = false; state.user.value = null
  await toggle()
  expect(state.login).toHaveBeenCalledOnce()
  expect(state.fetch).not.toHaveBeenCalled()
  expect(root.querySelector('.user-menu')).toBeNull()
})
