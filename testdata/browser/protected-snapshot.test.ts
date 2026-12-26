import { beforeEach, expect, it, vi } from 'vitest'

const { evalBrowserView, callProtocol } = vi.hoisted(() => ({ evalBrowserView: vi.fn(), callProtocol: vi.fn() }))
vi.mock('../../src/services/browser/eval', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/browser/eval')>(), evalBrowserView,
}))
vi.mock('../../src/services/browser/protocol', () => ({ callProtocol }))
vi.mock('../../src/services/browser/capabilities', () => ({
  browserCapabilities: async () => ({ snapshotViaScript: true, scriptFrameIdentities: true }),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(null) }))

import { readBrowserPage } from '../../src/services/browser/appBrowser'
import { cachedPageSnap } from '../../src/services/browser/engine/pageSnap'
import { locatorFromCache, popupDestinations } from '../../src/services/browser/engine/refs'

const document = { frameId: 'top', loaderId: 'login-document', url: 'https://uai.unipus.cn/portal/sso/login' }
const protectedError = '当前登录文档已填写敏感凭据，禁止任意脚本和整页截图。'

beforeEach(() => {
  evalBrowserView.mockReset()
  callProtocol.mockReset()
})

it('keeps row labels and disabled controls in the host receipt without making static evidence clickable', async () => {
  evalBrowserView.mockResolvedValueOnce({
    url: 'https://example.com/list',
    refs: [{ id: 'e1', name: '导论', role: 'link', context: '南校区 周二', disabled: true, locator: { by: 'css', value: '#course' } }],
    lines: [{ role: 'status', text: '正在加载…', busy: true }, { role: 'row', text: '周三 东门 17:25' }],
  })
  const page = await readBrowserPage('classes')
  expect(page).toMatchObject({ busy: true, refs: [{ disabled: true, context: '南校区 周二' }] })
  expect(page.snapshot).toContain('link "导论" [ref=e1] [disabled] context="南校区 周二"')
  expect(page.snapshot).toContain('row "周三 东门 17:25"')
  expect(cachedPageSnap('classes')?.busy).toBe(true)
  expect(locatorFromCache('classes', 'e2')).toBeNull()
})

it('does not publish popup destinations alongside page refs', async () => {
  const popupUrl = 'https://example.com/details?opaque=private'
  evalBrowserView.mockResolvedValueOnce({ url: 'https://example.com/list',
    refs: [{ id: 'e1', name: '详情', role: 'link', opensTab: true, popupUrl, locator: { by: 'css', value: '#link' } }] })
  const page = await readBrowserPage('links')
  expect(JSON.stringify(page)).not.toContain('opaque')
  expect(JSON.stringify(cachedPageSnap('links'))).not.toContain('opaque')
  expect(popupDestinations.get(cachedPageSnap('links')!.refs[0])).toBe(popupUrl)
})

it('reads the protected login form through the host and binds clickable refs to that document', async () => {
  evalBrowserView.mockRejectedValueOnce(protectedError)
  callProtocol.mockResolvedValueOnce({ frames: [{ ...document, framePath: '' }] }).mockResolvedValueOnce({
    ok: true, nodes: [
      { tag: 'input', visible: true, selector: '#account', hasValue: true, value: 'fixture-account', attributes: { placeholder: '账号' } },
      { tag: 'input', visible: true, selector: '#password', hasValue: true, text: 'fixture-password', attributes: { type: 'password' } },
      { tag: 'button', visible: true, selector: '#submit', text: '登录' },
      { tag: 'div', visible: true, selector: '#message', text: '请输入验证码', attributes: { role: 'alert' } },
    ],
  })

  const page = await readBrowserPage('protected-login', { controlEpoch: 7 })
  expect(page).toMatchObject({ url: document.url, captcha: true, protectedSnapshot: true, refs: [
    { name: '账号', value: '已填写' }, { name: '密码', value: '已填写' }, { name: '登录' }, { name: '请输入验证码' },
  ] })
  expect(page.snapshot).toContain('button "登录" [ref=e3]')
  expect(JSON.stringify(page)).not.toContain('fixture-account')
  expect(JSON.stringify(cachedPageSnap('protected-login'))).not.toContain('fixture-password')
  expect(locatorFromCache('protected-login', 'e3')).toMatchObject({
    by: 'css', value: '#submit', frameId: document.frameId, loaderId: document.loaderId,
  })
  expect(callProtocol.mock.calls.map(([, op]) => op)).toEqual(['snapshot', 'website_document'])
  expect(callProtocol).toHaveBeenNthCalledWith(2, 'protected-login', 'website_document',
    expect.objectContaining({ action: 'query', host: 'uai.unipus.cn', document }), { expectedEpoch: 7 })
  const query = callProtocol.mock.calls[1][2]
  expect(query.limit).toBeGreaterThan(1)
  expect(query.textLimit).toBeUndefined()
})

it('does not retry ordinary errors or cache controls from a changed login document', async () => {
  evalBrowserView.mockRejectedValueOnce(new Error('浏览器尚未打开'))
  expect(await readBrowserPage('closed-login')).toMatchObject({ error: '浏览器尚未打开', refs: [] })
  expect(callProtocol).not.toHaveBeenCalled()

  evalBrowserView.mockRejectedValueOnce(new Error(protectedError))
  callProtocol.mockResolvedValueOnce({ frames: [{ ...document, framePath: '' }] })
    .mockRejectedValueOnce(new Error('当前文档已更换，请重新读取'))
  expect(await readBrowserPage('changed-login')).toMatchObject({ error: '当前文档已更换，请重新读取', refs: [] })
  expect(cachedPageSnap('changed-login')).toBeNull()
})
