import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import source from '../../src-tauri/src/webview2_input/probe.js?raw'

describe('Windows frame navigation hit testing', () => {
  let dom: JSDOM
  afterEach(() => dom?.window.close())

  function fixture(markup = '<a href="javascript:void(0);" title="作业"><span>作业</span></a>') {
    dom = new JSDOM('<iframe></iframe><main>' + markup + '</main>', { runScripts: 'outside-only' })
    const { document } = dom.window
    const target = document.querySelector<HTMLElement>('main > *')!
    const frame = document.querySelector('iframe')!
    frame.focus()
    const scroll = vi.fn()
    const click = vi.fn()
    target.addEventListener('click', click)
    target.scrollIntoView = scroll
    const bounds = { left: 0, top: 396, width: 180, height: 54 }
    target.getBoundingClientRect = () => bounds as DOMRect
    const hit = vi.fn(() => target.firstElementChild || target)
    document.elementFromPoint = hit
    const probe = dom.window.eval('(' + source + ')')
    return { probe: (checkLink = true) => probe.call(target, checkLink), target, frame, click, bounds, hit }
  }

  it('keeps the same binding across motion, checks hover separately and never clicks', () => {
    const { target, probe, click, bounds, frame } = fixture()
    const initial = probe()
    expect(initial).toMatchObject({ ok:true, x:90, y:423, navigation:{ focusedFrame:true, hovered:false } })
    const matches = target.matches.bind(target)
    target.matches = selector => selector === ':hover' || matches(selector)
    bounds.left = 18
    const after = probe()
    expect(after).toMatchObject({ ok:true, x:108, y:423, navigation:{ hovered:true, binding:initial.navigation.binding } })
    target.focus()
    expect(probe().navigation.focusedFrame).toBe(false)
    frame.remove()
    expect(probe().navigation).toBeUndefined()
    expect(click).not.toHaveBeenCalled()
  })

  it('invalidates a repurposed control and rejects covered, disabled or detached links', () => {
    const { target, probe, frame, hit } = fixture()
    const initial = probe().navigation.binding
    target.setAttribute('href', '/other')
    expect(probe().navigation.binding).not.toEqual(initial)
    target.setAttribute('href', 'javascript:void(0);')
    target.textContent = '提交作业'
    expect(probe().navigation.binding).not.toEqual(initial)
    hit.mockReturnValue(frame)
    expect(probe()).toEqual({ ok:false, reason:'covered' })
    target.setAttribute('aria-disabled', 'true')
    expect(probe()).toEqual({ ok:false, reason:'disabled' })
    target.remove()
    expect(probe()).toEqual({ ok:false, reason:'not_found' })
  })

  it('does not expose a link binding in a general ready check', () => {
    const { probe } = fixture()
    expect(probe(false).navigation).toBeUndefined()
    expect(JSON.stringify(probe(false))).not.toContain('作业')
  })

  it.each([
    '<input type="text">', '<button type="submit">提交</button>', '<a data-zerror-private>private</a>',
    '<a><input type="password"></a>', '<div role="checkbox">A</div>',
    '<a role="button">提交作业</a>', '<a aria-checked="true">选项</a>',
  ])('does not route non-navigation or protected controls through the link path %s', markup => {
    const { probe } = fixture(markup)
    expect(probe().navigation).toBeUndefined()
  })
})
