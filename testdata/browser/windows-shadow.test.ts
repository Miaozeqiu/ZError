import { JSDOM } from 'jsdom'
import { afterEach, expect, it } from 'vitest'
import { formatAriaSnapshot, SNAPSHOT_SCRIPT, windowsSnapshotScript } from '../../src/services/browser/engine/snapshot'
import { locatorFromCache, publicRefs, rememberPageRefs, type PageRef } from '../../src/services/browser/engine/refs'
import { locatorsToTry } from '../../src/services/browser/engine/locate'
import source from '../../src-tauri/src/webview2_input.js?raw'
import binding from '../../src-tauri/src/webview2_input/shadow.js?raw'
import probeScript from '../../src-tauri/src/webview2_input/probe.js?raw'
import selection from '../../src-tauri/src/webview2_input/select_for_fill.js?raw'
import credentialField from '../../src-tauri/src/browser_credential_field.js?raw'

let dom: JSDOM
afterEach(() => {
  rememberPageRefs('components', [])
  dom?.window.close()
})
function fixture(markup = '<label>标题<input id="shared" value="draft-123"></label><button>查看说明</button>') {
  dom = new JSDOM('<input id="shared" aria-label="标题"><button>查看说明</button><demo-panel id="outer"></demo-panel>',
    { runScripts: 'outside-only', url: 'https://example.test/' })
  const win = dom.window
  const doc = win.document
  const proto = win.HTMLElement.prototype
  proto.getBoundingClientRect = () => new win.DOMRect(2, 4, 120, 40)
  proto.getClientRects = function () { return [this.getBoundingClientRect()] as unknown as DOMRectList }
  proto.scrollIntoView = () => {}
  const host = doc.querySelector('demo-panel')!
  const outer = host.attachShadow({ mode: 'open' })
  const inner = outer.appendChild(doc.createElement('demo-editor'))
  const root = inner.attachShadow({ mode: 'open' })
  root.innerHTML = markup
  const input = root.querySelector('input')!
  doc.elementFromPoint = () => host
  outer.elementFromPoint = () => inner
  root.elementFromPoint = () => input
  const read = (script = windowsSnapshotScript()) => {
    const snap = win.eval(script)
    const refs: PageRef[] = snap.refs
    const bound = refs.filter(ref => ref.locator.by === 'shadow')
    rememberPageRefs('components', refs)
    return { refs, bound, snap }
  }
  // Exercise the same composition as the WebView2 isolated world.
  const resolve = win.eval('((loc, doc) => (' + source + ')(loc, doc, ' + binding + '))')
  const probe = win.eval('(' + probeScript + ')')
  const select = win.eval('(function(phase){return ' + selection + '.call(this,phase,' + credentialField + ');})')
  return { doc, host, inner, outer, root, input, read, resolve, probe, select }
}

it('binds nested controls without overwriting duplicate light DOM refs or entering a value into the snapshot', () => {
  const { read, resolve, input, root, doc, probe, select } = fixture()
  const { refs, bound } = read()
  expect(bound.map(ref => [ref.role, ref.name])).toEqual([['textbox', '标题'], ['button', '查看说明']])
  const locator = locatorFromCache('components', bound[0].id)!
  expect(locatorsToTry(locator)).toEqual([expect.objectContaining({ by: 'shadow', value: locator.value })])
  expect(JSON.stringify(publicRefs(bound))).not.toMatch(/draft-123|shared|demo-panel/)
  expect(formatAriaSnapshot(refs)).not.toMatch(/draft-123|shared|demo-panel/)
  expect(JSON.stringify(bound)).not.toContain('draft-123')
  expect(resolve(locator)).toBe(input)
  expect(probe.call(input, false)).toMatchObject({ ok: true, x: 62, y: 24 })
  expect(select.call(input, 'focus')).toBe('range')
  expect(select.call(input, 'verify')).toBe('range')
  expect(input.selectionEnd).toEqual(input.value.length)
  expect(doc.querySelector('input')!.value).toBe('')
  expect(resolve(bound[1].locator)).toBe(root.querySelector('button'))
  expect(read(windowsSnapshotScript(true)).bound.map(ref => ref.name)).toEqual(['标题', '查看说明'])
  expect(read(SNAPSHOT_SCRIPT).refs).toEqual(refs.filter(r => r.locator.by !== 'shadow'))
})

it('collects control state and accessible names without echoing entered text or link targets', () => {
  const { read } = fixture(`<h3 id="heading">备注</h3><textarea aria-labelledby="heading">private-text</textarea>
    <label><input type="checkbox" checked>已选</label>
    <select aria-label="颜色"><option>蓝</option><option>绿</option></select>
    <button disabled>继续</button><a href="/private/path?token=test" target="_blank">参考</a>`)
  const { bound } = read()
  expect(publicRefs(bound)).toMatchObject([
    { name: '备注', role: 'textbox' }, { name: '已选', checked: true },
    { name: '颜色', nativeSelect: { options: ['蓝', '绿'] } }, { name: '继续', disabled: true },
    { name: '参考', opensTab: true },
  ])
  expect(JSON.stringify(publicRefs(bound))).not.toMatch(/private-text|private\/path/)
})

it('keeps real submit signals while ignoring an untyped button without a form', () => {
  const { read, root, resolve } = fixture(`<button form="f">查看说明</button>
    <button type="submit">下一步</button><button id="submit-exam">继续</button>
    <form action="/first"><button>提交</button></form>`)
  const [plain, explicit, named, inside] = read().bound.map(ref => ref.locator)
  expect(plain.value).not.toContain('submit')
  for (const loc of [explicit, named, inside]) expect(loc.value).toContain('submit')
  expect(resolve(plain)).toBe(root.firstElementChild)
  const form = root.querySelector('form')!
  form.setAttribute('action', '/second')
  expect(resolve(inside).reason).toBe('invalid')
  form.id = 'f'
  expect(resolve(plain).reason).toBe('invalid')
  expect(read().bound[0].locator.value).toContain('submit')
})

it('skips private, hidden, unnamed, editable, file and closed controls', () => {
  const { read, root } = fixture(`<div data-zerror-private><button>隐藏</button></div>
    <button hidden>隐藏</button><button inert>忽略</button><button aria-hidden="true">忽略</button>
    <div contenteditable><button>正文</button></div><button></button>
    <input type="file" aria-label="资料"><custom-panel></custom-panel>`)
  root.querySelector('custom-panel')!.attachShadow({ mode: 'closed' }).innerHTML = '<button>内部</button>'
  expect(read().bound).toEqual([])
})

it.each(['type="password"', 'autocomplete="one-time-code"', 'autocomplete="cc-number"'])(
  'disables the additional bindings on sensitive pages (%s)', attrs => {
    const { read } = fixture('<button>查看</button><input ' + attrs + ' aria-label="安全信息">')
    const { bound, snap } = read()
    expect(snap.sensitive).toBe(true)
    expect(bound).toEqual([])
  },
)

it.each(['label', 'identity', 'type', 'private', 'position', 'root', 'lift'])(
  'rejects %s changes between snapshot, resolution and input', mode => {
    const { doc, inner, input, read, resolve, probe, select } = fixture()
    const loc = read().bound[0].locator
    expect(probe.call(input, false).ok).toBe(false)
    expect(resolve(loc)).toBe(input)
    expect(select.call(input, 'focus')).toBe('range')
    if (mode === 'label') input.setAttribute('aria-label', '新标题')
    if (mode === 'identity') input.id = 'different'
    if (mode === 'type') input.type = 'password'
    if (mode === 'private') inner.setAttribute('data-zerror-private', '')
    if (mode === 'position') input.before(doc.createElement('span'))
    if (mode === 'root') inner.id = 'another'
    if (mode === 'lift') doc.body.append(input)
    expect(resolve(loc)).toMatchObject({ reason: 'invalid' })
    expect(probe.call(input, false).ok).toBe(false)
    expect(select.call(input, 'verify')).toBe(false)
    expect(input.value).toBe('draft-123')
  },
)

it('rejects stale links, malformed bindings, or another frame without searching by name', () => {
  const { root, read, resolve } = fixture('<a href="/help">查看说明</a>')
  const loc = read().bound[0].locator
  expect(resolve(loc)).toBe(root.firstElementChild)
  for (const overrides of [{ framePath: '1' }, { framePath: '0/../1' }, { frame: 'other' }, { nth: 2 },
    { backend: 1 }, { fileInput: true }, { value: '[]' }, { value: '[[-1,-2]]' }, { value: '查看说明' }]) {
    expect(resolve({ ...loc, ...overrides }).reason).toBeTruthy()
  }
  expect(resolve(loc, true).reason).toBe('invalid')
  root.firstElementChild!.setAttribute('href', '/submit')
  expect(resolve(loc).reason).toBe('invalid')
})

it.each(['outer', 'inner', 'document'])('checks the hit through the %s layer', layer => {
  const { outer, doc, root, input, read, resolve, probe } = fixture()
  expect(resolve(read().bound[0].locator)).toBe(input)
  const context = layer === 'outer' ? outer : layer === 'inner' ? root : doc
  context.elementFromPoint = () => doc.querySelector('input')
  expect(probe.call(input, false)).toMatchObject({ ok: false, reason: 'covered' })
})
