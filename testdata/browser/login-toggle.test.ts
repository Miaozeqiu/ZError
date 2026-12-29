import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { SNAPSHOT_SCRIPT } from '../../src/services/browser/engine/snapshot'
import locateSource from '../../src-tauri/src/webview2_input.js?raw'
import probeSource from '../../src-tauri/src/webview2_input/probe.js?raw'

it('登录提示文本不是协议控件，勾选定位到真实标记并读取实时状态', () => {
  const dom = new JSDOM(`
    <div class="auto-login"><span class="check-input"></span>下次自动登录
      <div hidden>勾选后将在这台设备上保持登录</div>
    </div>
    <p>我已阅读并同意<a href="/privacy">隐私政策</a>和<a href="/terms">使用协议</a></p>
    <span role="checkbox" aria-checked="false">另一个选项</span>
    <button>普通按钮</button>`, { runScripts: 'outside-only', url: 'https://example.test/login' })
  try {
    const { window } = dom
    const { document } = window
    const rect = { width: 100, height: 24, left: 4, right: 104, top: 2, bottom: 26 } as DOMRect
    window.HTMLElement.prototype.getBoundingClientRect = () => rect
    window.HTMLElement.prototype.getClientRects = () => [rect] as any
    window.HTMLElement.prototype.scrollIntoView = () => {}
    const refs = () => window.eval(SNAPSHOT_SCRIPT).refs as Array<{ role: string; name: string; checked: boolean; locator: unknown }>
    const check = refs().find(r => r.name === '下次自动登录')
    expect(check).toMatchObject({ role: 'checkbox', checked: false })
    expect(refs().some(r => r.role === 'checkbox' && /协议|政策/.test(r.name))).toBe(false)
    const locate = window.eval(locateSource)
    const marker = document.querySelector('.check-input')!
    expect(locate(check!.locator)).toBe(marker)
    const probe = window.eval('(' + probeSource + ')')
    const inspect = (el: Element) => {
      document.elementFromPoint = () => el
      return probe.call(el, false)
    }
    expect(inspect(marker)).toMatchObject({ ok: true, checkable: true, checked: false })
    marker.classList.add('checked-input')
    expect(inspect(marker)).toMatchObject({ checkable: true, checked: true })
    expect(refs().find(r => r.name === check!.name)?.checked).toBe(true)
    expect(inspect(document.querySelector('button')!).checkable).toBe(false)
    expect(inspect(document.querySelector('a')!).checkable).toBe(false)
    const aria = document.querySelector('[role=checkbox]')!
    expect(inspect(aria)).toMatchObject({ checkable: true, checked: false })
    aria.setAttribute('aria-checked', 'true')
    expect(inspect(aria)).toMatchObject({ checkable: true, checked: true })
    aria.setAttribute('aria-checked', 'mixed')
    expect(inspect(aria).checkable).toBe(false)
  } finally { dom.window.close() }
})
