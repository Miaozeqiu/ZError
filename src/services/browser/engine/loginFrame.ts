import { callProtocol } from '../protocol'
import { browserCapabilities } from '../capabilities'
import { listCachedPageRefs, rememberPageRefs, type PageRef } from './refs'

const fields = ['account', 'password', 'submit'] as const
type Field = typeof fields[number]
export type LoginBinding = {
  root: string; topLoader: string; frameId: string; loaderId: string; owner: number
  origin: string; kind: 'phone' | 'email' | 'account'; account: number; password: number; submit: number
}
export type LoginTarget = { binding: LoginBinding; action: Field }
type Form = {
  binding: LoginBinding; accountFilled: boolean; passwordFilled: boolean; submitted: boolean
  disabled: boolean; uncertain?: boolean; blocked: '' | 'rejected' | 'challenge' | 'unconfirmed'
  signal?: 'rejected' | 'verification_error' | 'slider' | 'select' | 'image' | 'code' | 'verification' | 'mention' | ''
}

export async function readLoginFrame(id: string, control?: { expectedEpoch: number }): Promise<Form | undefined> {
  if (!(await browserCapabilities()).secureLoginFrame) return
  const result = await callProtocol(id, 'login_frame', { action: 'inspect' }, control)
  if (result.ok !== true) throw new Error(String(result.error || '无法确认内嵌登录表单'))
  if (result.form === null) return
  const form = result.form as Form
  const b = form?.binding
  if (!b?.root || !b.topLoader || !b.frameId || !b.loaderId || !b.origin?.startsWith('https://') ||
    !['phone', 'email', 'account'].includes(b.kind) || !fields.every(field => Number.isSafeInteger(b[field]) && b[field] > 0)) {
    throw new Error('内嵌登录表单身份不完整，请重新核对页面')
  }
  return form
}

const fieldRef = (b: LoginBinding, field: Field) => 'e9000' + b[field]
// Reference identity expires with the current page cache. The native guard
// remains authoritative even when the cache has been invalidated.
const written = new WeakSet<LoginBinding>()
export const hasWrittenLogin = (id: string) => listCachedPageRefs(id).some(ref =>
  ref.locator.login && written.has(ref.locator.login.binding))
export function recordLoginFill(target: LoginTarget, nextField: unknown) {
  const b = target.binding
  written.add(b)
  const privacy = '此文档受保护，禁止脚本和截图。页面变化仅用 browser_get_page 核对。'
  if (nextField === 'submit') return privacy + '登录已获授权时，使用 browser_click(ref="' + fieldRef(b, 'submit') + '") 一次，出现验证即停。'
  if (nextField !== 'password' && nextField !== 'account') return privacy
  return privacy + '使用 ' + nextField + ' 的凭据引用和 browser_type，ref="' + fieldRef(b, nextField) + '"。'
}
const accountName = { phone: '手机号', email: '邮箱', account: '账号' }
function challengeNotice(signal: Form['signal']) {
  switch (signal) {
    case 'slider': return '登录页提示拖动滑块，请用户在官网完成。'
    case 'select': return '登录页提示按要求点选，请用户在官网完成。'
    case 'image': return '登录页显示图形验证码提示，请用户在官网完成。'
    case 'code': return '登录页出现验证码输入框，请用户在官网填写，不要在聊天中索取验证码。'
    default: return '登录页提示需要验证，具体方式尚未确认。'
  }
}
export const loginNotice = (form: Form) => form.blocked === 'challenge' ? challengeNotice(form.signal) + ' 宿主已暂停操作，勿重复提交。'
  : form.blocked === 'unconfirmed' ? '只发现验证相关文字，未确认有验证控件。宿主已暂停操作，请先核对页面，勿重复提交。'
  : form.blocked === 'rejected' && form.signal === 'verification_error' ? '登录页提示验证失败或失效，已停止重试。'
  : form.blocked === 'rejected' ? '登录页显示错误，停止重试。'
  : form.uncertain ? '登录字段回执不确定，停止重试。'
  : form.submitted ? '已发送登录，正在核对结果。不可再次点击。' : ''

export const loginRefs = (form: Form): PageRef[] => {
  const b = form.binding
  return fields.map(action => {
    const name = action === 'account' ? accountName[b.kind] : action === 'password' ? '密码' : '登录'
    const role = action === 'submit' ? 'button' : 'textbox'
    const filled = action === 'account' ? form.accountFilled : action === 'password' && form.passwordFilled
    return {
      id: fieldRef(b, action), name, role,
      ...(filled ? { value: '已填写' } : {}),
      ...(form.submitted || form.uncertain || form.blocked || (action === 'submit' && form.disabled) ? { disabled: true } : {}),
      locator: { by: 'role', name, value: role, role, frameId: b.frameId, loaderId: b.loaderId, login: { binding: b, action } },
    }
  })
}

export function registerLoginFrame(id: string, form: Form) {
  const b = form.binding
  const refs = listCachedPageRefs(id).filter(ref => !ref.locator.login)
  rememberPageRefs(id, [...loginRefs(form), ...refs])
  return {
    origin: b.origin, method: accountName[b.kind],
    account_ref: fieldRef(b, 'account'), password_ref: fieldRef(b, 'password'), login_ref: fieldRef(b, 'submit'),
    account_filled: form.accountFilled, password_filled: form.passwordFilled,
    hint: '核对登录方式。先账号后密码，用 browser_type(ref,secret_ref) 填未填的字段，随后 browser_click(ref=login_ref) 一次。不要用 CSS、frame、截图或脚本。'
  }
}
