import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import source from '../../src-tauri/src/browser_element_action.js?raw'
import locateSource from '../../src-tauri/src/webview2_input.js?raw'

let dom: JSDOM
let action: (this: Element, op: string, args: Record<string, unknown>, other?: Element) => any

beforeEach(() => {
  dom = new JSDOM(`<select><option value="a">起始</option><optgroup disabled><option value="b">禁用</option></optgroup>
    <option value="c">目标</option><option value="d">重复</option><option value="e">重复</option></select>
    <input type="file" id="hidden" style="display:none"><input type="file" id="other">`,
    { url: 'https://fixture.example/form', runScripts: 'dangerously' })
  action = dom.window.eval(`(${source})`)
})
afterEach(() => dom.window.close())

it('验证原生下拉框选择，拒绝歧义或禁用的选项，重复选择不派发 change', () => {
  const select = dom.window.document.querySelector('select')!
  const changed = vi.fn()
  select.addEventListener('change', changed)
  expect(action.call(select, 'select', { value: '重复' })).toMatchObject({ ok: false, reason: 'ambiguous' })
  expect(action.call(select, 'select', { value: 'b' })).toMatchObject({ ok: false, reason: 'disabled' })
  expect(action.call(select, 'select', { value: '目标' })).toMatchObject({ ok: true, value: 'c' })
  expect(action.call(select, 'select', { value: 'c' })).toMatchObject({ ok: true })
  expect(select.value).toBe('c')
  expect(changed).toHaveBeenCalledTimes(1)
})

it('报告容器实际滚动距离并保留横纵方向', () => {
  const container = dom.window.document.body
  container.scrollBy = vi.fn(({ left = 0, top = 0 }) => { container.scrollLeft += left; container.scrollTop += top })
  expect(action.call(container, 'scroll', { x: 24, y: 60 })).toMatchObject({ ok: true, deltaX: 24, deltaY: 60 })
  expect(container.scrollBy).toHaveBeenCalledWith({ left: 24, top: 60, behavior: 'instant' })
})

it('能定位隐藏文件控件，绑定确认仅对原输入框和本轮 token 有效', () => {
  const locate = dom.window.eval(locateSource)
  const first = dom.window.document.querySelector('#hidden')!
  const other = dom.window.document.querySelector('#other')!
  expect(locate({ by: 'css', value: '#hidden', fileInput: true })).toBe(first)
  expect(action.call(first, 'file_probe', { token: 'chosen-file' })).toMatchObject({ ok: true, origin: 'https://fixture.example' })
  expect(action.call(first, 'file_validate', { token: 'chosen-file' })).toEqual({ ok: true })
  expect(action.call(other, 'file_validate', { token: 'chosen-file' })).toMatchObject({ ok: false, dispatched: false })
  expect(action.call(first, 'file_validate', { token: 'reused-token' })).toMatchObject({ ok: false, dispatched: false })
  first.remove()
  expect(action.call(first, 'file_validate', { token: 'chosen-file' })).toMatchObject({ ok: false, dispatched: false })
})
