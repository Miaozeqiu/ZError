// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
const state = vi.hoisted(() => ({ user: null as any, loggedIn: null as any, login: vi.fn() }))
vi.mock('../../src/services/app/auth', async () => {
  const { ref } = await import('vue')
  state.user = ref({ id: 1, nickname: '测试用户', api_call_count: 100 }); state.loggedIn = ref(true)
  return { authUser: state.user, isLoggedIn: state.loggedIn, openLoginDialog: state.login, userDisplayName: () => '测试用户',
    fetchAuthUser: vi.fn().mockResolvedValue({}), logoutAuth: vi.fn() }
})
vi.mock('@blobatar/vue', () => ({ Blobatar: { render: () => null } }))
vi.mock('@blobatar/vue/gaze', () => ({ useGaze: () => ({ lookAt: vi.fn() }) }))
vi.mock('../../src/components/ui/RechargeDialog.vue', () => ({ default: { template: '<div class="test-recharge-dialog">充值弹窗</div>' } }))
import SidebarUserEntry from '../../src/views/sidebar/SidebarUserEntry.vue'
import ModelResponseHint from '../../src/components/ui/ModelResponseHint.vue'

let app: App, root: HTMLElement
beforeEach(() => { vi.clearAllMocks(); state.loggedIn.value = true; root = document.createElement('div'); document.body.append(root) })
afterEach(() => { app.unmount(); root.remove() })
it('积分右侧的充值打开软件弹窗并关闭菜单', async () => {
  app = createApp({ render: () => h(SidebarUserEntry) }); app.mount(root)
  root.querySelector<HTMLButtonElement>('.user-chip')!.click(); await nextTick()
  const recharge = root.querySelector<HTMLButtonElement>('.user-menu-balance .user-menu-recharge')!
  expect(recharge.previousElementSibling?.className).toBe('user-menu-balance-value')
  expect([...root.querySelectorAll('.user-menu-item')].some(item => item.textContent === '充值')).toBe(false)
  recharge.click(); await nextTick()
  expect(root.querySelector('.test-recharge-dialog')).not.toBeNull()
  expect(root.querySelector('.user-menu')).toBeNull()
})

it.each([true, false])('积分不足入口根据登录状态打开充值或登录：%s', async loggedIn => {
  state.loggedIn.value = loggedIn
  app = createApp({ render: () => h('div', [h(SidebarUserEntry), h(ModelResponseHint, { message: 'HTTP 402: 积分不足' })]) })
  app.mount(root)
  root.querySelector<HTMLButtonElement>('.recharge-action')!.click(); await nextTick()
  expect(!!root.querySelector('.test-recharge-dialog')).toBe(loggedIn)
  expect(state.login).toHaveBeenCalledTimes(loggedIn ? 0 : 1)
})

it('其他模型平台余额不足时不引导给 ZError 充值', () => {
  app = createApp({ render: () => h(ModelResponseHint, { message: 'HTTP 402: Insufficient Balance' }) }); app.mount(root)
  expect(root.querySelector('.recharge-action')).toBeNull()
})
