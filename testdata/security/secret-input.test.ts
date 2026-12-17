// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
const native = vi.hoisted(() => ({ invoke: vi.fn(), clipboard: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: native.clipboard }))
import SecureSecretInput from '../../src/components/ui/SecureSecretInput.vue'
let app: App, root: HTMLDivElement
const reference = '{{secret:site/example.test/password}}'
const model = ref(reference)
const mount = (kind: 'password' | 'api' = 'password') => {
  root = document.createElement('div'); document.body.append(root)
  app = createApp({ render: () => h(SecureSecretInput, { kind, modelValue: model.value, 'onUpdate:modelValue': value => { model.value = value } }) })
  app.mount(root)
}
const field = () => root.querySelector('input')!
const click = (label: string) => root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click()
beforeEach(() => { native.invoke.mockReset(); native.clipboard.mockClear(); model.value = reference; mount() })
afterEach(() => { app.unmount(); root.remove(); vi.useRealTimers() })
describe('system-verified saved credential fields', () => {
  it('requests native verification before revealing, never writes the revealed value into settings, and hides after 30 seconds', async () => {
    vi.useFakeTimers()
    let resolve!: (value: unknown) => void
    native.invoke.mockReturnValue(new Promise(done => { resolve = done }))
    click('查看密码'); await nextTick()
    expect(field().value).toMatch(/^•+$/)
    expect(native.invoke).toHaveBeenCalledWith('secure_secret_action', { reference, action: 'reveal' })
    resolve({ value: 'synthetic-password' }); await nextTick(); await nextTick()
    expect(field().value).toBe('synthetic-password'); expect(field().type).toBe('text')
    expect(model.value).toBe(reference)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(field().value).toMatch(/^•+$/); expect(field().type).toBe('password')
  })
  it('keeps cancelled authentication hidden and performs a fresh native check when copying saved values', async () => {
    native.invoke.mockRejectedValueOnce(new Error('已取消系统验证，未显示或复制凭据'))
    click('查看密码'); await nextTick(); await nextTick()
    expect(field().value).toMatch(/^•+$/); expect(root.querySelector('.secret-feedback')).toBeNull()
    native.invoke.mockResolvedValueOnce({ copied: true })
    click('复制密码'); await nextTick(); await nextTick()
    expect(native.invoke).toHaveBeenLastCalledWith('secure_secret_action', { reference, action: 'copy' })
    expect(native.clipboard).not.toHaveBeenCalled(); expect(field().value).toMatch(/^•+$/); expect(model.value).toBe(reference)
  })
  it('still reports verification failures while keeping the saved password hidden', async () => {
    native.invoke.mockRejectedValueOnce('系统身份验证未通过，请重试')
    click('查看密码'); await nextTick(); await nextTick()
    expect(root.querySelector('.secret-feedback')?.textContent).toBe('系统身份验证未通过，请重试')
    expect(field().value).toMatch(/^•+$/); expect(model.value).toBe(reference)
  })
  it('discards a late result after switching records and clears visible text when the app loses focus', async () => {
    let resolve!: (value: unknown) => void
    native.invoke.mockReturnValueOnce(new Promise(done => { resolve = done }))
    click('查看密码'); model.value = '{{secret:site/another.test/password}}'; await nextTick()
    resolve({ value: 'stale-password' }); await nextTick(); await nextTick()
    expect(field().value).toMatch(/^•+$/)
    native.invoke.mockResolvedValueOnce({ value: 'new-password' })
    click('查看密码'); await nextTick(); await nextTick()
    expect(field().value).toBe('new-password')
    window.dispatchEvent(new Event('blur')); await nextTick()
    expect(field().value).toMatch(/^•+$/)
  })
  it('preserves newly typed text across secure autosave, and drops its edit buffer on blur', async () => {
    field().dispatchEvent(new FocusEvent('focus'))
    field().value = 'newly-typed-value'; field().dispatchEvent(new Event('input', { bubbles: true })); await nextTick()
    expect(model.value).toBe('newly-typed-value')
    model.value = reference; await nextTick()
    expect(field().value).toBe('newly-typed-value')
    field().dispatchEvent(new FocusEvent('blur')); await nextTick()
    expect(field().value).toMatch(/^•+$/)
    expect(native.invoke.mock.calls.every(([command]) => command === 'secure_site_password_length')).toBe(true)
  })

  it.each(['Backspace', 'Delete'])('隐藏的 API Key 可通过 %s 清空，无需查看或读取原值', async key => {
    app.unmount(); root.remove()
    model.value = '{{secret:model/first/apiKey}}'
    native.invoke.mockResolvedValue(32)
    mount('api')
    await vi.waitFor(() => expect(field().value).toBe('•'.repeat(32)))
    field().focus(); field().select()
    expect(model.value).toBe('{{secret:model/first/apiKey}}')
    const deletion = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    field().dispatchEvent(deletion)
    await nextTick()
    expect(deletion.defaultPrevented).toBe(true)
    expect(model.value).toBe('')
    expect(field().value).toBe('')
    expect(field().placeholder).toBe('')
    expect(native.invoke).not.toHaveBeenCalledWith('secure_secret_action', expect.anything())
  })

  it('隐藏状态可通过粘贴直接替换 API Key，普通退格继续编辑新值', async () => {
    app.unmount(); root.remove()
    model.value = '{{secret:model/first/apiKey}}'
    mount('api')
    field().dispatchEvent(new FocusEvent('focus'))
    field().value = 'synthetic-new-key'
    field().dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }))
    await nextTick()
    expect(model.value).toBe('synthetic-new-key')
    expect(field().type).toBe('password')
    const deletion = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
    field().dispatchEvent(deletion)
    expect(deletion.defaultPrevented).toBe(false)
    expect(model.value).toBe('synthetic-new-key')
    expect(native.invoke).not.toHaveBeenCalledWith('secure_secret_action', expect.anything())
  })

  it('输入法删除事件可清空隐藏凭据，延迟的查看结果不能恢复旧值', async () => {
    let finish!: (value: unknown) => void
    native.invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    field().focus(); field().select()
    click('查看密码'); await nextTick()
    field().dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }))
    await nextTick()
    finish({ value: 'stale-secret' }); await nextTick(); await nextTick()
    expect(model.value).toBe('')
    expect(field().value).toBe('')
    expect(field().type).toBe('password')
  })

  it('隐藏的 Key 支持光标定位和范围选择，长度加载完成不会把光标移到开头', async () => {
    app.unmount(); root.remove()
    let finish!: (length: number) => void
    native.invoke.mockReturnValueOnce(new Promise<number>(resolve => { finish = resolve }))
    model.value = '{{secret:model/first/apiKey}}'
    mount('api')
    field().focus(); field().setSelectionRange(2, 6, 'backward')
    expect(field().selectionStart).toBe(2)
    expect(field().selectionEnd).toBe(6)
    finish(24)
    await nextTick(); await nextTick(); await nextTick()
    expect(field().value).toBe('•'.repeat(24))
    expect(field().selectionStart).toBe(2)
    expect(field().selectionEnd).toBe(6)
    expect(field().selectionDirection).toBe('backward')
    expect(native.invoke).not.toHaveBeenCalledWith('secure_secret_action', expect.anything())
  })

  it('选中隐藏 Key 后整段粘贴直接替换，输入和自动保存后保持光标位置', async () => {
    field().focus(); field().select()
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'abcdef' } })
    field().dispatchEvent(paste)
    await nextTick(); await nextTick()
    expect(model.value).toBe('abcdef')
    expect(field().selectionStart).toBe(6)
    field().value = 'abcXdef'; field().setSelectionRange(4, 4)
    field().dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'X', bubbles: true }))
    await nextTick(); await nextTick()
    model.value = reference
    await nextTick(); await nextTick()
    expect(field().value).toBe('abcXdef')
    expect(field().selectionStart).toBe(4)
    expect(field().selectionEnd).toBe(4)
    expect(field().type).toBe('password')
    expect(native.invoke).not.toHaveBeenCalledWith('secure_secret_action', expect.anything())
  })

  it('局部编辑旧 Key 先验证，保留未选中的字符，始终隐藏且光标停在插入位置', async () => {
    let finish!: (value: unknown) => void
    native.invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    field().focus(); field().setSelectionRange(2, 5)
    field().dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'NEW', bubbles: true, cancelable: true }))
    await nextTick()
    expect(native.invoke).toHaveBeenLastCalledWith('secure_secret_action', { reference, action: 'reveal' })
    expect(field().value).toBe('•'.repeat(8)); expect(field().type).toBe('password')
    finish({ value: 'abcdefgh' }); await nextTick(); await nextTick(); await nextTick()
    expect(model.value).toBe('abNEWfgh')
    expect(field().value).toBe('abNEWfgh'); expect(field().type).toBe('password')
    expect(field().selectionStart).toBe(5)
    expect(field().selectionEnd).toBe(5)
  })

  it('局部删除遵循选区，不把剩余圆点保存为 Key，取消验证不修改凭据', async () => {
    native.invoke.mockResolvedValueOnce({ value: 'abcdefgh' })
    field().focus(); field().setSelectionRange(3, 6)
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    await nextTick(); await nextTick(); await nextTick()
    expect(model.value).toBe('abcgh'); expect(field().selectionStart).toBe(3)
    field().blur(); model.value = reference; await nextTick()
    native.invoke.mockRejectedValueOnce(new Error('已取消系统验证，未显示或复制凭据'))
    field().focus(); field().setSelectionRange(1, 3)
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    await nextTick(); await nextTick()
    expect(model.value).toBe(reference)
    expect(field().value).toMatch(/^•+$/)
    expect(root.querySelector('.secret-feedback')).toBeNull()
  })

  it('旧内核的 input 回退也保留掩码两侧字符，不会提交圆点', async () => {
    native.invoke.mockResolvedValueOnce({ value: 'abcdefgh' })
    field().focus()
    field().value = '••X•••••'; field().setSelectionRange(3, 3)
    field().dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'X', bubbles: true }))
    await nextTick(); await nextTick(); await nextTick()
    expect(model.value).toBe('abXdefgh')
    expect(field().selectionStart).toBe(3)
  })

  it('包含多字节字符的密码按可见字符修改，光标按浏览器位置还原', async () => {
    app.unmount(); root.remove()
    native.invoke.mockResolvedValueOnce(3).mockResolvedValueOnce({ value: 'A😊B' })
    mount(); await nextTick(); await nextTick()
    field().focus(); field().setSelectionRange(1, 2)
    field().dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'Z', bubbles: true, cancelable: true }))
    await nextTick(); await nextTick(); await nextTick()
    expect(model.value).toBe('AZB'); expect(field().selectionStart).toBe(2)
  })

  it('局部编辑期间切换记录会丢弃旧结果，当前位置为零的退格不清空 Key', async () => {
    field().focus(); field().setSelectionRange(0, 0)
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    await nextTick()
    expect(model.value).toBe(reference)
    let finish!: (value: unknown) => void
    native.invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    field().setSelectionRange(1, 3)
    field().dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'Z', bubbles: true, cancelable: true }))
    model.value = '{{secret:site/another.test/password}}'; await nextTick()
    finish({ value: 'abcdefgh' }); await nextTick(); await nextTick()
    expect(model.value).toBe('{{secret:site/another.test/password}}')
    expect(field().value).toMatch(/^•+$/)
  })

  it('输入法结束后的重复 input 不会把掩码保存为密码', async () => {
    field().focus(); field().select()
    field().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    field().value = '新的密码'
    field().dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', data: '新的密码', isComposing: true, bubbles: true }))
    expect(model.value).toBe(reference)
    field().dispatchEvent(new CompositionEvent('compositionend', { data: '新的密码', bubbles: true }))
    field().dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition', data: '新的密码', bubbles: true }))
    await nextTick(); await nextTick()
    expect(model.value).toBe('新的密码')
    expect(field().value).toBe('新的密码')
    expect(field().selectionStart).toBe(4)
    expect(native.invoke).not.toHaveBeenCalledWith('secure_secret_action', expect.anything())
  })

  it('masks saved API keys using only the current key length', async () => {
    app.unmount()
    root.remove()
    const first = '{{secret:model/first/apiKey}}'
    const second = '{{secret:model/second/apiKey}}'
    let finishFirst!: (length: number) => void
    native.invoke.mockReset()
    native.invoke.mockReturnValueOnce(new Promise<number>(resolve => { finishFirst = resolve }))
    native.invoke.mockResolvedValueOnce(24)
    model.value = first
    mount('api')
    model.value = second
    await vi.waitFor(() => expect(field().value).toBe('•'.repeat(24)))
    finishFirst(12)
    await nextTick()
    await nextTick()

    expect(native.invoke.mock.calls).toEqual([
      ['secure_api_key_length', { reference: first }],
      ['secure_api_key_length', { reference: second }],
    ])
    expect(field().value).toBe('•'.repeat(24))
    expect(field().value).toMatch(/^•+$/)
    expect(field().type).toBe('password')
    expect(model.value).toBe(second)
  })
})
