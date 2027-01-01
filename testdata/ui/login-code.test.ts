// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import LoginDialog from '../../src/components/ui/LoginDialog.vue'
import { authToken, authUser } from '../../src/services/app/auth'

const api = vi.hoisted(() => ({ issue: vi.fn(), poll: vi.fn() }))
vi.mock('../../src/services/app/remoteHttp', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/app/remoteHttp')>(),
  readStoredAuthToken: () => '',
  rememberAuthToken: vi.fn(),
  remoteJson: async (url: string, init?: RequestInit) => {
    if (url === 'https://backend.zerrorai.com/trigger_login') return api.issue(init?.signal)
    if (url === 'https://backend.zerrorai.com/polling') return api.poll(JSON.parse(String(init?.body)).verification_code, init?.signal)
    if (url === 'https://backend.zerrorai.com/api/user/info') return { id: 1, nickname: '测试' }
    throw new Error('Unexpected request')
  },
}))

let app: App
const visible = ref(false)
const success = vi.fn()
const mismatch = { logged_in: false, error: 'IP mismatch' }
const loggedIn = { logged_in: true, user: { id: 1, nickname: '测试', token: 'test-token' } }
async function show(value: boolean) {
  visible.value = value
  await nextTick()
  await vi.advanceTimersByTimeAsync(0)
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  visible.value = false
  api.issue.mockResolvedValue({ verification_code: '012345' })
  api.poll.mockResolvedValue({ logged_in: false })
  app = createApp({ render: () => h(LoginDialog, {
    visible: visible.value, onSuccess: success, onClose: () => { visible.value = false },
  }) })
  app.mount(document.createElement('div'))
})
afterEach(() => {
  app.unmount()
  vi.useRealTimers()
  authToken.value = ''
  authUser.value = null
  localStorage.clear()
})

it('连续 IP mismatch 不会触发自动换码循环，用户可手动重试', async () => {
  for (let i = 0; i < 4; i++) api.poll.mockResolvedValueOnce(mismatch)
  await show(true)
  await vi.advanceTimersByTimeAsync(5000)
  expect(api.issue).toHaveBeenCalledTimes(1)
  expect(api.poll).toHaveBeenCalledTimes(3)
  expect(document.querySelector('.status')?.textContent).toContain('网络')
  const retry = document.querySelector<HTMLButtonElement>('.login-retry')!
  api.issue.mockResolvedValueOnce({ verification_code: '654321' })
  retry.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(api.issue).toHaveBeenCalledTimes(2)
  expect(api.poll.mock.calls.at(-1)?.[0]).toBe('654321')
})

it('暂时不匹配时仍然使用原码，正常轮询后可继续登录', async () => {
  api.poll.mockResolvedValueOnce(mismatch)
    .mockResolvedValueOnce({ logged_in: false })
    .mockResolvedValueOnce(mismatch)
    .mockResolvedValueOnce(mismatch)
    .mockResolvedValueOnce(loggedIn)
  await show(true)
  await vi.advanceTimersByTimeAsync(6000)
  expect(api.issue).toHaveBeenCalledTimes(1)
  expect(api.poll.mock.calls.map(([code]) => code)).toEqual(Array(5).fill('012345'))
  expect(success).toHaveBeenCalledTimes(1)
  expect(authToken.value).toBe('test-token')
  expect(visible.value).toBe(false)
})

it('关闭后重新打开，旧的取码响应不能覆盖新码或增加轮询', async () => {
  let finish!: (result: unknown) => void
  api.issue.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await show(true)
  await show(false)
  expect(api.issue.mock.calls[0][0].aborted).toBe(true)
  await show(true)
  finish({ verification_code: '999999' })
  await vi.advanceTimersByTimeAsync(1100)
  expect(api.poll.mock.calls.map(([code]) => code)).toEqual(['012345', '012345'])
})

it('关闭后到达的轮询结果不能登录或重启轮询', async () => {
  let finish!: (result: unknown) => void
  api.poll.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await show(true)
  await show(false)
  expect(api.poll.mock.calls[0][1].aborted).toBe(true)
  finish(loggedIn)
  await vi.advanceTimersByTimeAsync(2000)
  expect(authToken.value).toBe('')
  expect(success).not.toHaveBeenCalled()
  expect(api.poll).toHaveBeenCalledTimes(1)
})

it('重新打开时复用有效码，满五分钟停止轮询并提示手动刷新', async () => {
  await show(true)
  await show(false)
  await show(true)
  expect(api.issue).toHaveBeenCalledTimes(1)
  vi.setSystemTime(Date.now() + 300_001)
  await vi.advanceTimersByTimeAsync(2000)
  expect(api.issue).toHaveBeenCalledTimes(1)
  expect(api.poll).toHaveBeenCalledTimes(2)
  expect(document.querySelector('.status')?.textContent).toContain('过期')
  expect(document.querySelector('.login-retry')).toBeTruthy()
})
