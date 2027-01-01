import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { SNAPSHOT_SCRIPT } from '../../src/services/browser/engine/snapshot'
import { publicRefs, rememberPageRefs, resolveRefLocator } from '../../src/services/browser/engine/refs'
import { loginNotice, loginRefs, registerLoginFrame } from '../../src/services/browser/engine/loginFrame'
import { handleActTools } from '../../src/services/agent/tools/act'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'
import { cssSelectorFromArgs, looksLikeCssSelector } from '../../src/services/browser/engine/refs'

const probe = readFileSync('src-tauri/src/webview2_secrets/login_frame.js', 'utf8')
function fixture() {
  const dom = new JSDOM('<iframe></iframe>', { runScripts: 'outside-only', url: 'https://example.org/' })
  const win = dom.window.document.querySelector('iframe')!.contentWindow!
  const doc = win.document
  doc.body.innerHTML = '<input type="text" placeholder="邮箱" value="test-account"><input type="password" hidden>' +
    '<input type="password" value="test-password"><a href="javascript:void(0);">登&nbsp;录</a><a href="/reset">忘记密码</a>'
  const visible = () => Array.from(doc.body.children) as HTMLElement[]
  const elements = visible()
  const paint = () => {
    for (const [index, node] of visible().entries()) {
      node.innerText = node.textContent || ''
      node.getBoundingClientRect = () => ({ top: 40 * index, left: 0, width: 200, height: 40 } as DOMRect)
      node.checkVisibility = () => !node.hidden
    }
  }
  doc.elementFromPoint = (_x, y) => visible()[Math.floor(y / 40)] || null
  const inspect = () => {
    paint()
    return (win as any).eval(probe)(win.location.href)
  }
  return { dom, doc, elements, inspect }
}

describe('固定登录子页面识别', () => {
  it.each([
    ['切换至短信验证码登录\n获取验证码\n收不到验证码？', '', ''],
    ['了解安全验证的帮助中心', 'unconfirmed', 'mention'],
    ['请完成安全验证', 'challenge', 'verification'],
    ['请向右拖动滑块完成拼图', 'challenge', 'slider'],
    ['请依次点击图中文字', 'challenge', 'select'],
    ['请输入图片中的验证码', 'challenge', 'image'],
    ['验证码已过期，请完成验证', 'rejected', 'verification_error'],
    ['账号或密码错误\n验证码登录', 'rejected', 'rejected'],
  ])('区分验证类型、错误和一般提示 %s', (text, blocked, signal) => {
    const { dom, doc, inspect } = fixture()
    try {
      doc.body.innerText = text
      const info = JSON.parse(inspect().info)
      expect(info).toMatchObject({ blocked, signal })
      const notice = loginNotice(info)
      if (!blocked) expect(notice).toBe('')
      if (signal === 'mention') expect(notice).toContain('未确认')
      if (signal === 'slider') expect(notice).toContain('滑块')
      if (signal === 'verification_error') expect(notice).toContain('失效')
    } finally { dom.window.close() }
  })

  it('验证码字段必须可见且不可泄漏字段内容', () => {
    const { dom, doc, inspect } = fixture()
    try {
      const input = doc.createElement('input')
      input.autocomplete = 'one-time-code'
      input.value = 'fixture-token'
      doc.body.append(input)
      const signal = inspect().info
      expect(JSON.parse(signal)).toMatchObject({ blocked: 'challenge', signal: 'code' })
      expect(signal).not.toContain('fixture-token')
      input.hidden = true
      expect(JSON.parse(inspect().info)).toMatchObject({ blocked: '', signal: '' })
    } finally { dom.window.close() }
  })

  it('只导出可见控件和分类，不回传账号、密码或页面正文', () => {
    const { dom, doc, elements, inspect } = fixture()
    try {
      const r = inspect()
      expect(r.account).toBe(elements[0])
      expect(r.password).toBe(elements[2])
      expect(r.submit).toBe(elements[3])
      expect(JSON.parse(r.info)).toMatchObject({ kind: 'email', blocked: '' })
      expect(r.info).not.toMatch(/test-account|test-password|忘记密码/)
      doc.body.innerText = '账号或密码错误'
      expect(JSON.parse(inspect().info).blocked).toBe('rejected')
      doc.body.innerText = '请完成安全验证'
      expect(JSON.parse(inspect().info).blocked).toBe('challenge')
    } finally { dom.window.close() }
  })

  it('仅在登录表单和可见找回链接共同证明用途时兼容 new-password', () => {
    const { dom, doc, elements, inspect } = fixture()
    try {
      const form = doc.createElement('form')
      form.id = 'login-form'
      elements[2].setAttribute('autocomplete', 'new-password')
      form.append(...elements)
      doc.body.append(form)
      for (const [i, e] of elements.entries()) {
        e.innerText = e.textContent || ''
        e.checkVisibility = () => !e.hidden
        e.getBoundingClientRect = () => ({ top: i * 40, left: 0, width: 200, height: 40 } as DOMRect)
      }
      doc.elementFromPoint = (_x, y) => elements[Math.floor(y / 40)]
      expect(inspect().password).toBe(elements[2])
      elements[4].hidden = true
      expect(inspect()).toBeNull()
      elements[4].hidden = false
      form.id = 'registration'
      expect(inspect()).toBeNull()
    } finally { dom.window.close() }
  })

  it.each(['register', 'new-password', 'hidden', 'covered', 'duplicate', 'link', 'terms'])('拒绝不确定的表单 %s', variant => {
    const { dom, doc, elements, inspect } = fixture()
    try {
      if (variant === 'register') elements[3].textContent = '注册并登录'
      if (variant === 'new-password') elements[2].setAttribute('autocomplete', 'new-password')
      if (variant === 'hidden') elements[0].hidden = true
      if (variant === 'covered') doc.elementFromPoint = () => doc.body
      if (variant === 'duplicate') doc.body.append(elements[3].cloneNode(true))
      if (variant === 'link') elements[3].setAttribute('href', 'https://other.example.net/')
      if (variant === 'terms') elements[3].textContent = '同意协议并登录'
      expect(inspect()).toBeNull()
    } finally { dom.window.close() }
  })

  it('页面很长时优先保留弹窗方式，屏幕外停放的输入框和 iframe 不进入可见集合', () => {
    const dom = new JSDOM('<body>' + '<a href="/">课程</a>'.repeat(280) +
      '<li style="cursor:pointer">邮箱登录</li><iframe></iframe><input type=password placeholder="不可见"></body>',
    { runScripts: 'outside-only', url: 'https://example.org/' })
    try {
      const doc = dom.window.document
      dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
        const left = this.matches('iframe,input') ? -10000 : 0
        return { left, right: left + 200, top: 15, width: 200, height: 30 } as DOMRect
      }
      doc.elementFromPoint = () => doc.querySelector('li')
      const out = dom.window.eval(SNAPSHOT_SCRIPT)
      expect(out.refs[0]).toMatchObject({ role: 'tab', name: '邮箱登录' })
      expect(out.iframes[0].hidden).toBe(true)
      expect(out.refs.some((row: any) => row.name === '不可见')).toBe(false)
    } finally { dom.window.close() }
  })
})

it('将原生身份只保存在内部，禁止明文、重定向定位或普通点击替代登录表单操作', async () => {
  const binding = { origin: 'https://auth.example.org', root: 'root', topLoader: 'first', frameId: 'frame', loaderId: 'loader',
    owner: 4, account: 12, password: 13, submit: 14, kind: 'email' as const }
  const form = { binding, blocked: '' as const, accountFilled: false, passwordFilled: false, submitted: false, disabled: true }
  const id = 'login-frame'
  const refs = registerLoginFrame(id, form)
  expect(JSON.stringify(publicRefs(loginRefs(form)))).not.toMatch(/binding|loader|topLoader/)
  const callProtocol = vi.fn().mockResolvedValue({ ok: true, filled: true, nextField: 'password' })
  const common = {
    browserId: id, currentUrl: async () => 'https://www.example.org/', graphUrlOf: async () => '', graphNodeId: () => '',
    navigation: { isShell: () => false }, cssSelectorFromArgs, looksLikeCssSelector, resolveRefLocator,
    observeAfterClick: async (_id: string, result: unknown) => result, callProtocol,
  }
  const act = async (name: string, args: unknown) => JSON.parse((await handleActTools({ ...common, name, args }))!)
  try {
    expect(await act('browser_type', { ref: refs.account_ref, text: 'plain' })).toMatchObject({ dispatched: false })
    expect(await act('browser_click', { ref: refs.login_ref, selector: '#other' })).toMatchObject({ dispatched: false })
    expect(await act('browser_click', { ref: refs.login_ref, click_count: 2 })).toMatchObject({ dispatched: false })
    expect(callProtocol).not.toHaveBeenCalled()
    const secret_ref = '{{secret:site/auth.example.org/account}}'
    expect(await act('browser_type', { ref: refs.account_ref, secret_ref: '{{secret:site/auth.example.org/password}}' }))
      .toMatchObject({ ok: false, dispatched: false })
    const receipt = await act('browser_type', { ref: refs.account_ref, secret_ref })
    expect(receipt.hint).toContain(refs.password_ref)
    expect(JSON.stringify(receipt)).not.toContain(secret_ref)
    expect(callProtocol).toHaveBeenCalledWith(id, 'login_frame', { action: 'account', binding, secret_ref })
    expect(await act('browser_eval', { script: 'document.title' })).toMatchObject({ ok: false, dispatched: false })
    rememberPageSnap(id, { url: await common.currentUrl(), title: '', snapshot: '', refs: [], protectedSnapshot: true })
    expect(await act('browser_eval', { script: 'document.title' })).toMatchObject({ ok: false, dispatched: false })
    expect(callProtocol).toHaveBeenCalledTimes(1)
    await act('browser_click', { ref: refs.login_ref })
    expect(callProtocol).toHaveBeenLastCalledWith(id, 'login_frame', { action: 'submit', binding })
  } finally { rememberPageRefs(id, []); invalidatePageSnap(id) }
})
