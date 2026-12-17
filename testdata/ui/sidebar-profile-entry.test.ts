// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'

const auth = vi.hoisted(() => ({ login: vi.fn() }))
vi.mock('../../src/services/app/auth', async () => {
  const { ref } = await import('vue')
  return { authUser: ref(null), isLoggedIn: ref(false), openLoginDialog: auth.login }
})
vi.mock('@blobatar/vue', () => ({ Blobatar: { render: () => null } }))
vi.mock('@blobatar/vue/gaze', () => ({ useGaze: () => ({ lookAt: vi.fn() }) }))

import { isLoggedIn } from '../../src/services/app/auth'
import SidebarUserEntry from '../../src/views/sidebar/SidebarUserEntry.vue'

let app: App
let root: HTMLElement
afterEach(() => { app.unmount(); root.remove(); auth.login.mockClear() })

it.each([false, true])('点击头像直接进入个人中心（已登录：%s）', async loggedIn => {
  isLoggedIn.value = loggedIn
  root = document.createElement('div')
  document.body.append(root)
  const navigate = vi.fn()
  app = createApp({ render: () => h(SidebarUserEntry, { onNavigate: navigate }) })
  app.mount(root)
  root.querySelector<HTMLButtonElement>('button[aria-label="个人中心"]')!.click()
  await nextTick()
  expect(navigate).toHaveBeenCalledExactlyOnceWith('profile')
  expect(auth.login).not.toHaveBeenCalled()
  expect(root.querySelector('.user-menu')).toBeNull()
})
