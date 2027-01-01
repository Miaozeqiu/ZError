// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import inputSource from '../../src-tauri/src/browser_credential_input.js?raw'
import fieldSource from '../../src-tauri/src/browser_credential_field.js?raw'

// Exercise the same expressions as the isolated CDP call in both hosts.
const inputCall = window.eval(`(function(...args) { return (${inputSource}).call(this, ${fieldSource}, ...args) })`)
const example = 'test-only-中文-([.*])'

function setup(attributes: string) {
  document.body.innerHTML = `<input ${attributes}><button>another target</button>`
  const field = document.querySelector('input')!
  const events = vi.fn()
  field.addEventListener('input', events)
  field.getClientRects = () => [{ width: 52, height: 28 }] as any
  field.scrollIntoView = () => {}
  field.checkVisibility = () => true
  document.elementFromPoint = () => field
  const describe = (purpose = 'site') => inputCall.call(field, purpose)
  const write = (purpose = 'site', origin = location.origin, type = field.type) =>
    inputCall.call(field, purpose, origin, type, example)
  return { field, events, describe, write }
}
afterEach(() => { document.body.innerHTML = '' })

it.each([
  ['type="password" autocomplete="section-a current-password"', 'site'],
  ['autocomplete="username" type="email"', 'site'],
  ['type="password" autocomplete="new-password"', 'verified-login'],
  ['autocomplete="one-time-code"', 'verification-code'],
])('原生填写校验字段用途，只返回元数据和布尔回执 %s %s', (attributes, purpose) => {
  const { field, events, describe, write } = setup(attributes)
  expect(describe(purpose)).toEqual({ origin: location.origin, type: field.type })
  expect(write(purpose)).toBe(true)
  expect(field.hasAttribute('data-zerror-private')).toBe(true)
  expect(field.value).toBe(example)
  expect(events).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(describe(purpose))).not.toContain(example)
})

it.each([
  ['type="text" autocomplete="section-a CURRENT-PASSWORD"', 'site'],
  ['type="password" autocomplete="username"', 'site'],
  ['type="password" autocomplete="new-password"', 'site'],
  ['type="text" autocomplete="section-a new-password"', 'verified-login'],
  ['type="number" autocomplete="one-time-code"', 'site'],
  ['type="text" autocomplete="cc-number"', 'site'],
  ['type="text" autocomplete="username"', 'verification-code'],
  ['type="password"', 'verification-code'],
  ['type="email" disabled', 'site'],
  ['type="password" readonly', 'site'],
  ['type="password"', 'unknown'],
])('拒绝冲突的凭据控件及未知用途 %s %s', (attributes, purpose) => {
  const { field, events, describe, write } = setup(attributes)
  expect(describe(purpose)).toBeNull()
  expect(write(purpose)).toBe(false)
  expect(field.value).toBe('')
  expect(events).not.toHaveBeenCalled()
})

it.each(['otp', 'password', 'disabled', 'focus', 'covered', 'replaced'])('焦点事件后重新确认原目标 %s', change => {
  const { field, events, describe, write } = setup('type="text" autocomplete="username"')
  const target = describe()
  field.addEventListener('focus', () => {
    if (change === 'otp') field.autocomplete = 'one-time-code'
    if (change === 'password') field.type = 'password'
    if (change === 'disabled') field.disabled = true
    if (change === 'focus') document.querySelector('button')!.focus()
    if (change === 'covered') document.elementFromPoint = () => document.body
    if (change === 'replaced') field.replaceWith(field.cloneNode())
  })
  expect(write('site', target.origin, target.type)).toBe(false)
  expect(events).not.toHaveBeenCalled()
  expect(field.value).toBe('')
})

it('来源不符不执行，发送事件后值被修改不报告成功或允许重试', () => {
  const { field, events, write } = setup('type="password"')
  expect(write('site', 'https://other.example')).toBe(false)
  expect(events).not.toHaveBeenCalled()
  field.addEventListener('input', () => { field.value = 'changed-by-page' })
  expect(write()).toBeNull()
  expect(events).toHaveBeenCalledTimes(1)
})
