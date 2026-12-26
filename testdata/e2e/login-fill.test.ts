import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import locatorSource from '../../src-tauri/src/webview2_input.js?raw'
import { SNAPSHOT_SCRIPT } from '../../src/services/browser/engine/snapshot'
import { rememberPageRefs, locatorFromCache, type PageRef } from '../../src/services/browser/engine/refs'
import { buildLocateBoxScript } from '../../src/services/browser/engine/locate'

let dom: JSDOM
function snapshot(body: string, setup?: (window: JSDOM['window']) => void) {
  dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, {
    url: 'https://fixture.example/login', runScripts: 'outside-only',
  })
  // jsdom has no layout. Model distinct target positions and non-rendered
  // inputs so a wrong ordinal cannot pass by returning the same coordinates.
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.closest('[hidden], [data-zero]')) return new dom.window.DOMRect()
    return new dom.window.DOMRect(this.hasAttribute('data-target') ? 50 : 250, 30, 120, 30)
  }
  dom.window.HTMLElement.prototype.getClientRects = function () {
    return (this.closest('[hidden]') ? [] : [this.getBoundingClientRect()]) as unknown as DOMRectList
  }
  setup?.(dom.window)
  const result = dom.window.eval(SNAPSHOT_SCRIPT) as { refs: PageRef[] }
  rememberPageRefs('login', result.refs)
  return result
}

afterEach(() => {
  rememberPageRefs('login', [])
  dom?.window.close()
})

function expectTarget(ref: PageRef) {
  const cached = locatorFromCache('login', ref.id)!
  expect(cached).toMatchObject(ref.locator)
  const target = dom.window.document.querySelector('[data-target]')
  expect(target).toBeTruthy()
  expect.soft(dom.window.eval(locatorSource)(cached)).toBe(target)
  expect(dom.window.eval(buildLocateBoxScript(cached))).toMatchObject({ ok: true, x: 110, y: 45 })
}

describe('登录页快照定位', () => {
  it.each(['hidden', 'aria-hidden="true"', 'inert', 'style="opacity:0"', 'data-zero'])(
    '同名输入框的父级带有 %s 时，快照和两种执行路径都命中可见用户名框',
    (attr) => {
      const field = 'aria-label="用户名" placeholder="请输入用户名/手机号"'
      const result = snapshot(`<form>
        <div ${attr}><input ${field}></div>
        <label>用户名</label><input ${field} data-target>
        <label for="password">密码</label>
        <input id="password" type="password" placeholder="请输入密码" value="fake-not-a-secret">
        <button type="submit">登录</button>
      </form>`)
      expect(JSON.stringify(result)).not.toContain('fake-not-a-secret')
      const boxes = result.refs.filter(item => item.role === 'textbox' && /用户名/.test(item.name))
      expect(boxes).toHaveLength(1)
      expect(boxes[0].locator).toMatchObject({
        by: 'css', value: expect.stringContaining('placeholder'), name: expect.stringMatching(/用户名/),
      })
      expectTarget(boxes[0])
    },
  )

  it('同名链接的序号只计入可见项，隐藏副本不能把第二项的操作错移到第一项', () => {
    const result = snapshot(`<div aria-hidden="true"><a href="/trap">详情</a></div>
      <a href="/first">详情</a><a href="/second" data-target>详情</a>`)
    const links = result.refs.filter(item => item.role === 'link' && item.name === '详情')
    expect(links).toHaveLength(2)
    expect(links[1].locator).toMatchObject({ by: 'role', nth: 2 })
    expectTarget(links[1])
  })

  it('不把折叠区域、未分配插槽和隐藏框架中的同名按钮算作可见候选', () => {
    const result = snapshot(`<details><summary>展开</summary><button>查询</button></details>
      <section><button>查询</button></section>
      <div inert><iframe></iframe></div>
      <button data-target>查询</button>`, (window) => {
      window.document.querySelector('section')!.attachShadow({ mode: 'open' })
      const frame = window.document.querySelector('iframe')!.contentDocument!
      const duplicate = frame.createElement('button')
      duplicate.textContent = '查询'
      duplicate.getBoundingClientRect = window.HTMLElement.prototype.getBoundingClientRect
      duplicate.getClientRects = window.HTMLElement.prototype.getClientRects
      frame.body.append(duplicate)
    })
    const matches = result.refs.filter(item => item.role === 'button' && item.name === '查询')
    expect(matches).toHaveLength(1)
    expectTarget(matches[0])
  })

  it('获取快照后目标变为不可操作时，不能继续沿用旧定位', () => {
    const result = snapshot('<div><button data-target>下一步</button></div>')
    const cached = locatorFromCache('login', result.refs.find(item => item.role === 'button')!.id)!
    dom.window.document.querySelector('div')!.setAttribute('inert', '')
    expect(dom.window.eval(locatorSource)(cached)).toEqual({ reason: 'not_found' })
    expect(dom.window.eval(buildLocateBoxScript(cached))).toMatchObject({ ok: false, reason: 'hidden' })
  })
})
