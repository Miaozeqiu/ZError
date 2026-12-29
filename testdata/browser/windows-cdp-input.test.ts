import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import locatorSource from '../../src-tauri/src/webview2_input.js?raw'
import verifyFillSource from '../../src-tauri/src/webview2_input/verify_fill.js?raw'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))

beforeEach(() => {
  vi.resetModules()
  invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === 'browser_capabilities') return { cdpInput: true, pageScriptActions: true }
    if (command === 'browser_protocol' && args.op === 'native_input') return { ok: true, dispatched: true }
    throw new Error('Unexpected script fallback')
  })
})
afterEach(() => vi.restoreAllMocks())

it('routes Windows clicks and typing through native input even when script snapshots remain enabled', async () => {
  const { clickByLocator, fillByLocator } = await import('../../src/services/browser/engine/act')
  expect(await clickByLocator('win', { by: 'role', value: 'button', name: '登录' })).toMatchObject({ ok: true })
  expect(await fillByLocator('win', { by: 'css', value: '#account' }, '中文')).toMatchObject({ ok: true })
  expect(invoke.mock.calls.filter(([command]) => command === 'browser_eval')).toHaveLength(0)
  expect(invoke.mock.calls.filter(([command]) => command === 'browser_protocol').map(([,args]) => args.args.op)).toEqual(['click', 'fill'])
})

it('keeps dispatched native input uncertain if navigation interrupted verification', async () => {
  invoke.mockImplementation(async command => command === 'browser_capabilities' ? { cdpInput: true }
    : { ok: false, dispatched: true, reason: 'invalid', error: '页面文档已变化，请重新读取后操作' })
  const { fillByLocator } = await import('../../src/services/browser/engine/act')
  const result = await fillByLocator('win', { by: 'css', value: '#title', frame: 'editor' }, '测试标题')
  expect(result).toMatchObject({ ok: false, dispatched: true, reason: 'unstable', retry: false })
  expect(result.requiresRefresh).not.toBe(true)
  expect(invoke.mock.calls.filter(([command]) => command === 'browser_protocol')).toHaveLength(1)
})

it('does not retry or execute a page script after an uncertain native write', async () => {
  invoke.mockImplementation(async command => {
    if (command === 'browser_capabilities') return { cdpInput: true, pageScriptActions: true }
    throw new Error('CDP response timed out')
  })
  const { clickByLocator } = await import('../../src/services/browser/engine/act')
  expect(await clickByLocator('win', { by: 'css', value: '#submit' })).toMatchObject({ ok: false, retry: false })
  expect(invoke.mock.calls.filter(([command]) => command === 'browser_protocol')).toHaveLength(1)
  expect(invoke.mock.calls.some(([command]) => command === 'browser_eval')).toBe(false)
})

it('uses native movement with the snapshot locator on Windows', async () => {
  const { actOnBrowser } = await import('../../src/services/browser/engine/act')
  const locator = { by: 'css' as const, value: '#menu', framePath: '0/1' }
  expect(await actOnBrowser('win', { op: 'hover', locator })).toMatchObject({ ok: true })
  const calls = invoke.mock.calls.filter(([command]) => command !== 'browser_capabilities')
  expect(calls).toEqual([['browser_protocol', expect.objectContaining({
    op: 'native_input', args: expect.objectContaining({ op: 'hover', locators: [expect.objectContaining(locator)] }),
  })]])
  invoke.mockRejectedValueOnce(new Error('页面文档已变化，请重新读取后操作'))
  expect(await actOnBrowser('win', { op: 'hover', locator })).toMatchObject({ ok: false, reason: 'invalid', requiresRefresh: true })
})

it('fixed locator probes refuse ambiguous matches and select an explicit ordinal without clicking', () => {
  const dom = new JSDOM('<button>进入学习</button><button>进入学习</button>', { runScripts: 'dangerously' })
  try {
    dom.window.HTMLElement.prototype.getClientRects = function () { return [{ width: 10, height: 10 }] as any }
    let clicks = 0
    dom.window.document.addEventListener('click', () => clicks++)
    const locate = dom.window.eval(locatorSource)
    expect(locate({ by: 'role', value: 'button', name: '进入学习' })).toMatchObject({ reason: 'ambiguous' })
    expect(locate({ by: 'role', value: 'button', name: '进入学习', nth: 2 })).toBe(dom.window.document.querySelectorAll('button')[1])
    expect(clicks).toBe(0)
  } finally { dom.window.close() }
})

it('prefers a unique full role label over a longer label but respects ordinals and real duplicates', () => {
  const dom = new JSDOM('<a>发放对象</a><a>发放</a>', { runScripts: 'dangerously', url: 'https://example.test/' })
  try {
    dom.window.HTMLElement.prototype.getClientRects = () => [{ width: 10, height: 10 }] as any
    const locate = dom.window.eval(locatorSource)
    const ref = { by: 'role', value: 'link', name: '发放' }
    const links = dom.window.document.querySelectorAll('a')
    expect(locate(ref)).toBe(links[1])
    expect(locate({ ...ref, nth: 1 })).toBe(links[0])
    expect(locate({ ...ref, name: '发' })).toMatchObject({ reason: 'ambiguous' })
    expect(locate({ by: 'css', value: 'a', name: '发放' })).toMatchObject({ reason: 'ambiguous' })
    links[0].textContent = '发放'
    expect(locate(ref)).toMatchObject({ reason: 'ambiguous' })
  } finally { dom.window.close() }
})

it('matches a snapshot card by its rendered lines without guessing between duplicate captions', () => {
  const dom = new JSDOM('<section><div><p>作业</p><p>布置与批阅作业</p></div></section><aside>作业</aside>', { runScripts: 'dangerously' })
  try {
    dom.window.HTMLElement.prototype.getClientRects = () => [{ width: 10, height: 10 }] as any
    const card = dom.window.document.querySelector('div')!
    Object.defineProperty(card, 'innerText', { value: '作业\n布置与批阅作业' })
    const locate = dom.window.eval(locatorSource)
    const ref = { by: 'text', value: '作业 布置与批阅作业', exact: true }
    expect(locate(ref)).toBe(card)
    expect(locate({ ...ref, value: '作业' })).toMatchObject({ reason: 'ambiguous' })
    expect(locate({ ...ref, value: '作业 布置与 批阅作业' })).toMatchObject({ reason: 'not_found' })
    expect(locate({ ...ref, value: '作业 布置与批阅测验' })).toMatchObject({ reason: 'not_found' })
  } finally { dom.window.close() }
})

it('verifies WebView2 multiline editing without losing empty lines or accepting merged text', () => {
  const dom = new JSDOM('<p contenteditable="true"></p>', { runScripts: 'dangerously' })
  try {
    const verify = dom.window.eval(verifyFillSource)
    const editor = dom.window.document.querySelector('p')!
    Object.defineProperty(editor, 'isContentEditable', { value: true })
    editor.innerHTML = '第一行<div>第二行</div><div><br></div><div>最后一行</div><div><br></div>'
    expect(verify.call(editor, '第一行\n第二行\n\n最后一行\n')).toBe(true)
    expect(verify.call(editor, '第一行\r\n第二行\r\n\r\n最后一行\r\n')).toBe(true)
    expect(verify.call(editor, '第一行第二行最后一行')).toBe(false)
    expect(verify.call(editor, '第一行\n第二行\n最后一行\n')).toBe(false)
    expect(verify.call(editor, '第一行\n第二行\n\n最后一行')).toBe(false)
    editor.innerHTML = '<div><br></div><div>A</div><div>B </div>'
    expect(verify.call(editor, '\nA\nB ')).toBe(true)
    expect(verify.call(editor, '\nA\nB')).toBe(false)
    editor.innerHTML = 'a<br>b'
    expect(verify.call(editor, 'a\nb')).toBe(true)
    expect(verify.call(editor, 'ab')).toBe(false)
    editor.innerHTML = 'a<div><input value="other">b</div>'
    expect(verify.call(editor, 'a\nb')).toBe(false)
    editor.remove()
    expect(verify.call(editor, 'ab')).toBe(false)
  } finally { dom.window.close() }
})
