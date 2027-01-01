import { JSDOM } from 'jsdom'
import { afterEach, expect, it } from 'vitest'
import selectSource from '../../src-tauri/src/webview2_input/select_for_fill.js?raw'
import credentialField from '../../src-tauri/src/browser_credential_field.js?raw'

let dom: JSDOM
function field(markup = '<input>') {
  dom = new JSDOM(markup + '<input id="another">', { runScripts: 'outside-only' })
  const doc = dom.window.document
  const input = doc.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')!
  const other = doc.querySelector<HTMLInputElement>('#another')!
  const prepare = dom.window.eval(selectSource)
  const check = dom.window.eval(credentialField)
  const selection = (phase: 'focus' | 'select' | 'verify') => prepare.call(input, phase, check)
  return { doc, input, other, selection }
}
afterEach(() => dom.window.close())

it.each(['type="password"', 'autocomplete="section-a current-password"', 'autocomplete="new-password"',
  'autocomplete="section-a USERNAME webauthn"'])('requires secure fill for a live credential field with %s', attrs => {
  const { doc, input, selection } = field('<input ' + attrs + '>')
  expect(selection('focus')).toBe('credential')
  expect(doc.activeElement).not.toBe(input)
})

it('checks again when the element becomes a login field after focus or selection', () => {
  const { input, selection } = field('<input placeholder="密码是什么含义？">')
  expect(selection('focus')).toBe('range')
  input.setAttribute('type', 'password')
  expect(selection('verify')).toBe(false)
  input.setAttribute('type', 'text')
  input.blur()
  input.addEventListener('focus', () => input.setAttribute('autocomplete', 'current-password'))
  expect(selection('focus')).toBe('credential')
})

it.each(['<input>', '<textarea></textarea>', '<input type="search">', '<input type="tel">', '<input type="url">'])(
  'selects the entire original field without dispatching a shortcut or changing text in %s',
  markup => {
    const { input, selection } = field(markup)
    input.value = '园艺🌿 05'
    const events: string[] = []
    for (const name of ['input', 'beforeinput', 'keydown', 'keyup', 'change']) {
      input.addEventListener(name, event => { events.push(name); event.preventDefault() })
    }
    expect(selection('focus')).toBe('range')
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(input.value.length)
    expect(input.value).toBe('园艺🌿 05')
    expect(selection('verify')).toBe('range')
    expect(events).toEqual([])
  },
)
it.each(['disabled', 'readOnly', 'aria', 'moved', 'selection', 'removed', 'inert'])(
  'aborts a prefilled edit after %s without repairing a lost focus or selection',
  mode => {
    const { input, other, doc, selection } = field()
    input.value = '原文'
    expect(selection('focus')).toBe('range')
    if (mode === 'moved') other.focus()
    if (mode === 'disabled') input.disabled = true
    if (mode === 'readOnly') input.readOnly = true
    if (mode === 'aria') input.setAttribute('aria-readonly', 'true')
    if (mode === 'selection') input.setSelectionRange(1, 1)
    if (mode === 'removed') input.remove()
    if (mode === 'inert') input.parentElement!.setAttribute('inert', '')
    expect(selection('verify')).toBe(false)
    if (mode === 'moved') expect(doc.activeElement).toBe(other)
    if (mode === 'selection') expect(input.selectionStart).toBe(1)
    expect(input.value).toBe('原文')
    expect(other.value).toBe('')
  },
)
it('does not steal focus back from another field or select text in it', () => {
  const { input, other, selection } = field()
  other.value = '另一字段'
  input.addEventListener('focus', () => other.focus())
  expect(selection('focus')).toBe(false)
  expect(selection('select')).toBe(false)
  expect(other.selectionStart).toBe(other.selectionEnd)
})
it('a verified child selection never focuses an unfocused target', () => {
  const { input, selection } = field()
  input.value = '已有标题'
  expect(selection('select')).toBe(false)
  input.focus()
  expect(selection('select')).toBe('range')
  expect(selection('verify')).toBe('range')
})
it('preserves native shortcut handling for inputs without a range API', () => {
  const { selection } = field('<input type="number">')
  expect(selection('focus')).toBe('keyboard')
  expect(selection('verify')).toBe('keyboard')
})
it('handles an empty field without inventing a selection', () => {
  const { input, selection } = field()
  expect(selection('focus')).toBe('range')
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe(0)
  expect(selection('verify')).toBe('range')
})
