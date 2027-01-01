import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
let dom: JSDOM

const layout = (win: any) => {
  win.HTMLElement.prototype.getBoundingClientRect = function () {
    return { x: 10, y: 10, left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30, toJSON() {} }
  }
  win.HTMLElement.prototype.scrollIntoView = () => {}
  const style = win.document.createElement('style')
  style.textContent = '* { opacity: 1; visibility: visible; }'
  win.document.head.appendChild(style)
}
beforeEach(() => {
  vi.resetModules(); invoke.mockReset()
  dom = new JSDOM('<title>系统浏览器</title><body><button id="action">测试按钮</button><input id="entry"><input id="box" type="checkbox"></body>',
    { url: 'https://fixture.example/', runScripts: 'dangerously', pretendToBeVisual: true })
  layout(dom.window)
  invoke.mockImplementation(async (command, args) => {
    if (command === 'browser_capabilities') return { snapshotViaScript: true, pageScriptActions: true }
    if (command === 'browser_eval') return JSON.stringify(dom.window.eval(args.script))
    if (command === 'browser_state') return { id: args.id, url: dom.window.location.href }
    throw new Error(`未使用的原生操作：${command}`)
  })
})
afterEach(() => { dom.window.close(); vi.restoreAllMocks() })

it('系统 WebView 的页面快照包含控件和可用引用，沿用调用者的控制代次', async () => {
  const { readBrowserPage } = await import('../../src/services/browser/appBrowser')
  const page = await readBrowserPage('system', { controlEpoch: 7 })
  expect(page.error).toBeUndefined()
  expect(page.snapshot).toContain('测试按钮')
  expect(page.refs.length).toBeGreaterThan(0)
  expect(invoke.mock.calls.filter(([name]) => name === 'browser_eval')[0][1]).toMatchObject({ expectedEpoch: 7 })
  expect(invoke.mock.calls.some(([name]) => name === 'browser_protocol')).toBe(false)
})

it('WebView2 保留脚本快照，并从宿主取得可用于跨域子框读取的真实文档身份', async () => {
  const frame = { frameId: 'cdp-id', loaderId: 'cdp-loader', name: 'frame_content', framePath: '0', url: 'https://child.example/course' }
  const { readBrowserPage } = await import('../../src/services/browser/appBrowser')
  dom.window.document.body.insertAdjacentHTML('beforeend', '<iframe id="frame_content" src="https://child.example/course"></iframe>')
  // jsdom exposes unloaded cross-origin documents. Model the browser's access check.
  const iframe = dom.window.document.querySelector('iframe')!
  const frameWindow = iframe.contentWindow!
  Object.defineProperty(iframe, 'contentWindow', {
    value: { get location() { throw new dom.window.DOMException('Blocked cross-origin access', 'SecurityError') },
      close: () => frameWindow.close() },
  })
  invoke.mockImplementation(async (command, args) => {
    if (command === 'browser_capabilities') return { snapshotViaScript: true, scriptFrameIdentities: true }
    if (command === 'browser_eval') return JSON.stringify(dom.window.eval(args.script))
    if (command === 'browser_protocol' && args.op === 'frame_identities') return { frames: [frame], framesCapped: true }
    throw new Error(command)
  })
  const page = await readBrowserPage('windows', { controlEpoch: 7, maxFrames: 1 })
  expect(page.snapshot).toContain('测试按钮')
  expect(page.iframes).toMatchObject([{ id: 'frame_content' }])
  expect(page.frames).toEqual([frame])
  expect(page.framesCapped).toBe(true)
  expect(invoke).toHaveBeenCalledWith('browser_protocol', expect.objectContaining({
    id: 'windows', op: 'frame_identities', expectedEpoch: 7,
    args: expect.objectContaining({ url: 'https://fixture.example/', maxFrames: 1 }),
  }))
  expect((await readBrowserPage('windows', { maxFrames: 0 })).frames).toEqual([])
  expect(invoke.mock.calls.filter(([name]) => name === 'browser_protocol')).toHaveLength(1)
})

it('子框身份返回前已发生页面切换时，旧快照与身份都不再可用', async () => {
  const { readBrowserPage } = await import('../../src/services/browser/appBrowser')
  const { invalidatePageSnap, cachedPageSnap } = await import('../../src/services/browser/engine/pageSnap')
  invoke.mockImplementation(async command => {
    if (command === 'browser_capabilities') return { snapshotViaScript: true, scriptFrameIdentities: true }
    if (command === 'browser_eval') return JSON.stringify({ url: 'https://fixture.example/', iframes: [{ path: '0', id: 'frame_content' }] })
    if (command === 'browser_protocol') {
      invalidatePageSnap('changed')
      return { frames: [{ frameId: 'old', loaderId: 'gone', url: 'https://child.example/' }] }
    }
    throw new Error(command)
  })
  expect(await readBrowserPage('changed')).toMatchObject({ frames: [], refs: [], error: expect.stringContaining('过期') })
  expect(cachedPageSnap('changed')).toBeNull()
})

it('点击只派发一次，填写保留中文和引号并触发页面事件', async () => {
  const { clickByLocator, fillByLocator } = await import('../../src/services/browser/engine/act')
  let clicks = 0, changes = 0
  dom.window.document.querySelector('#action')!.addEventListener('click', () => clicks++)
  dom.window.document.querySelector('#entry')!.addEventListener('input', () => changes++)
  expect(await clickByLocator('system', { by: 'text', value: '测试按钮' })).toMatchObject({ ok: true })
  expect(clicks).toBe(1)
  expect(await fillByLocator('system', { by: 'css', value: '#entry' }, '中文 "value"')).toMatchObject({ ok: true, filled: true })
  expect((dom.window.document.querySelector('#entry') as HTMLInputElement).value).toBe('中文 "value"')
  expect(changes).toBe(1)
})

it('通过页面事件打开和离开悬停菜单，不发送按下或点击', async () => {
  const { actOnBrowser } = await import('../../src/services/browser/engine/act')
  const { document } = dom.window
  const trigger = document.querySelector('#action')!
  const next = document.querySelector('#entry')!
  let hit = trigger
  document.elementFromPoint = () => hit
  const events: string[] = []
  for (const event of ['mouseenter', 'mouseover', 'mousemove', 'mouseleave', 'mousedown', 'click']) {
    trigger.addEventListener(event, () => events.push(event))
  }
  expect(await actOnBrowser('system', { op: 'hover', locator: { by: 'css', value: '#action' } })).toMatchObject({ ok: true, hint: expect.stringContaining('CSS :hover') })
  hit = next
  expect(await actOnBrowser('system', { op: 'hover', locator: { by: 'css', value: '#entry' } })).toMatchObject({ ok: true })
  expect(events).toEqual(['mouseover', 'mouseenter', 'mousemove', 'mouseleave'])
})

it('填写回执只确认写入，不回传一次性验证码或网页修改后的字段内容', async () => {
  const { fillByLocator } = await import('../../src/services/browser/engine/act')
  const entry = dom.window.document.querySelector<HTMLInputElement>('#entry')!
  entry.setAttribute('autocomplete', 'one-time-code')
  const fill = () => fillByLocator('system', { by: 'css', value: '#entry' }, '123098')
  const ok = await fill()
  expect(ok).toMatchObject({ ok: true, filled: true })
  expect(JSON.stringify(ok)).not.toContain('123098')
  entry.addEventListener('change', () => {
    entry.type = 'password'
    entry.value = 'private-page-mutation'
  })
  const changed = await fill()
  expect(changed.ok).toBe(false)
  expect(JSON.stringify(changed)).not.toContain('private-page-mutation')
})

it.each([['type', 'password'], ['autocomplete', 'section-a current-password'], ['autocomplete', 'username']])(
  '已手动填写的登录信息不进入快照、引用和回执，普通输入不能覆盖 %s=%s', async (key, value) => {
    const input = dom.window.document.createElement('input')
    input.setAttribute(key, value)
    input.id = 'password'; input.value = 'private-manual-value'
    dom.window.document.body.appendChild(input)
    const { readBrowserPage } = await import('../../src/services/browser/appBrowser')
    const { fillByLocator } = await import('../../src/services/browser/engine/act')
    expect(JSON.stringify(await readBrowserPage('system'))).not.toContain('private-manual-value')
    const result = await fillByLocator('system', { by: 'css', value: '#password' }, 'new-private-value')
    expect(result).toMatchObject({ ok: false, dispatched: false, retry: false })
    expect(input.value).toBe('private-manual-value')
    expect(JSON.stringify(result)).not.toContain('private-value')
})

it.each([
  ['type="search" aria-label="搜索密码"', false],
  ['type="text" placeholder="密码是什么含义？"', false],
  ['type="password" hidden', false],
  ['type="password" disabled', false],
  ['type="password" readonly', false],
  ['type="password" autocomplete="new-password"', false],
  ['type="password" aria-label="输入内容"', true],
  ['autocomplete="section-form CURRENT-PASSWORD"', true],
  ['autocomplete="section-signin one-time-code"', true],
] as const)('只有可用的登录字段才是登录表单证据 %s', async (attrs, expected) => {
  dom.window.document.body.innerHTML = '<button>登录</button><input ' + attrs + '>'
  const { readBrowserPage } = await import('../../src/services/browser/appBrowser')
  expect(await readBrowserPage('system')).toMatchObject({ loginInput: expected })
})

it.each(['one-time-code', 'cc-number', 'cc-csc', 'cc-exp'])('不把手动填写的 %s 回传给模型', async token => {
  dom.window.document.body.innerHTML = '<input autocomplete="section-x ' + token + '" value="manual-secret">'
  const { readBrowserPage } = await import('../../src/services/browser/appBrowser')
  const page = await readBrowserPage('system')
  expect(page.error).toBeUndefined()
  expect(page.snapshot).toContain('已填写')
  expect(JSON.stringify(page)).not.toContain('manual-secret')
})

it('同名控件需要明确序号，不会擅自点击第一个', async () => {
  const { clickByLocator } = await import('../../src/services/browser/engine/act')
  dom.window.document.body.innerHTML = '<button>重复</button><button>重复</button>'
  let selected = 0
  dom.window.document.querySelectorAll('button').forEach((el, index) => el.addEventListener('click', () => selected = index + 1))
  expect(await clickByLocator('system', { by: 'text', value: '重复' })).toMatchObject({ ok: false, reason: 'ambiguous' })
  expect(selected).toBe(0)
  expect(await clickByLocator('system', { by: 'text', value: '重复', nth: 2 })).toMatchObject({ ok: true })
  expect(selected).toBe(2)
})

it('限定同源 iframe，不会因顶层有同名按钮而误点', async () => {
  const { clickByLocator } = await import('../../src/services/browser/engine/act')
  const frame = dom.window.document.createElement('iframe'); frame.id = 'child'
  dom.window.document.body.appendChild(frame)
  frame.contentDocument!.body.innerHTML = '<button>测试按钮</button>'
  layout(frame.contentWindow)
  await new Promise(resolve => setTimeout(resolve, 0))
  let top = 0, child = 0
  dom.window.document.querySelector('#action')!.addEventListener('click', () => top++)
  frame.contentDocument!.querySelector('button')!.addEventListener('click', () => child++)
  expect(await clickByLocator('system', { by: 'text', value: '测试按钮', frame: 'child' })).toMatchObject({ ok: true })
  expect(top).toBe(0); expect(child).toBe(1)
})

it('复选框设置保持幂等，不支持的操作不能变成左键点击', async () => {
  const { setCheckedByLocator, actOnBrowser } = await import('../../src/services/browser/engine/act')
  expect(await setCheckedByLocator('system', { by: 'css', value: '#box' }, true)).toMatchObject({ ok: true, checked: true })
  expect(await setCheckedByLocator('system', { by: 'css', value: '#box' }, true)).toMatchObject({ ok: true, checked: true })
  let clicks = 0; dom.window.document.querySelector('#action')!.addEventListener('click', () => clicks++)
  expect(await actOnBrowser('system', { op: 'rightclick', locator: { by: 'css', value: '#action' } })).toMatchObject({ ok: false })
  expect(clicks).toBe(0)
})

it('读取和写入通道失败都保留错误，不伪造空快照或重放写入', async () => {
  const { readBrowserPage } = await import('../../src/services/browser/appBrowser')
  const { clickByLocator } = await import('../../src/services/browser/engine/act')
  let evaluations = 0
  invoke.mockImplementation(async command => {
    if (command === 'browser_capabilities') return { snapshotViaScript: true, pageScriptActions: true }
    if (command === 'browser_state') return { url: 'https://fixture.example/' }
    if (command === 'browser_eval') { evaluations++; throw new Error('受保护页面禁止脚本读取') }
    throw new Error(command)
  })
  expect(await readBrowserPage('system')).toMatchObject({ error: '受保护页面禁止脚本读取' })
  expect(await clickByLocator('system', { by: 'css', value: '#action' })).toMatchObject({ ok: false, error: expect.stringContaining('受保护页面') })
  expect(evaluations).toBe(2)
})

it('CEF 继续使用原生快照，通道错误不触发脚本降级', async () => {
  invoke.mockImplementation(async command => {
    if (command === 'browser_capabilities') return { snapshotViaScript: false, pageScriptActions: false }
    if (command === 'browser_protocol') throw new Error('原生通道断开')
    if (command === 'browser_state') return { url: 'https://fixture.example/' }
    throw new Error(command)
  })
  const { readBrowserPage } = await import('../../src/services/browser/appBrowser')
  expect(await readBrowserPage('cef')).toMatchObject({ error: '原生通道断开' })
  expect(invoke.mock.calls.some(([name]) => name === 'browser_eval')).toBe(false)
})
