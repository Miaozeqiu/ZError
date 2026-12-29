import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
const { read, evaluate, invoke, busy } = vi.hoisted(() => ({ read: vi.fn(), evaluate: vi.fn(), invoke: vi.fn(), busy: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../../src/services/browser/appBrowser', () => ({ readBrowserPage: read }))
vi.mock('../../src/services/browser/eval', async () => ({
  ...await vi.importActual('../../src/services/browser/eval'), evalBrowserView: evaluate, isEvalActBusy: busy, waitMs: async () => {},
}))
import { attachActionSnapshot, observeAfterClick, waitForNavigation } from '../../src/services/browser/engine/wait'
import { rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

afterEach(() => vi.restoreAllMocks())
const prepare = () => {
  vi.clearAllMocks()
  let now = 1000
  vi.spyOn(Date, 'now').mockImplementation(() => now += 150)
  invoke.mockResolvedValue({ url: 'https://example.com' })
  evaluate.mockImplementation(async (_id: string, script: string) => script.includes('document.readyState') ? { ready: true, url: 'https://example.com' } : '')
  rememberPageSnap('observation', { url: 'https://example.com', title: '', snapshot: '- checkbox "A" [ref=e1] [checked=false]', refs: [] })
}

describe('点击成功但新页面快照超时', () => {
  const url = 'https://example.com'
  const pause = () => new Promise<never>(() => {})
  afterEach(() => { read.mockReset(); busy.mockReset(); vi.useRealTimers() })

  it('页面脚本仍占用队列时保留同一次读取，不让迟到的有效正文失效', async () => {
    vi.useFakeTimers()
    prepare()
    busy.mockReturnValue(true)
    read.mockImplementationOnce(() => new Promise(resolve => {
      setTimeout(() => resolve({ url, snapshot: '- text "已加载"' }), 2800)
    }))
    const pending = observeAfterClick('observation', { ok: true }, url)
    await vi.advanceTimersByTimeAsync(2900)
    expect(await pending).toMatchObject({ ok: true, snapshot: '- text "已加载"', domChanged: true })
    expect(read).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('脚本长期占线也有等待上限，仍至多补读一次', async () => {
    vi.useFakeTimers()
    prepare()
    busy.mockReturnValue(true)
    read.mockImplementation(pause)
    const pending = observeAfterClick('observation', { ok: true }, url)
    await vi.advanceTimersByTimeAsync(3900)
    expect(read).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1700)
    expect(await pending).toMatchObject({ snapshotStale: true, domChanged: false })
    expect(read).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('同一标签只补读一次，返回新正文，不重放动作或保留超时标记', async () => {
    vi.useFakeTimers()
    prepare()
    read.mockImplementationOnce(pause).mockResolvedValueOnce({ url, snapshot: '- text "更新后的记录"' })
    const pending = observeAfterClick('observation', { ok: true }, url)
    await vi.advanceTimersByTimeAsync(1600)
    const result = await pending
    expect(read).toHaveBeenCalledTimes(2)
    expect(result.snapshot).toContain('更新后的记录')
    expect(result.snapshotStale).toBeUndefined()
    expect(result.domChanged).toBe(true)
  })

  it('两次读取都超时不会循环，明确区分已点击和待核对的操作结果', async () => {
    vi.useFakeTimers()
    prepare()
    read.mockImplementation(pause)
    const pending = observeAfterClick('observation', { ok: true }, url)
    await vi.advanceTimersByTimeAsync(3200)
    const result = await pending
    expect(result).toMatchObject({ ok: true, snapshotStale: true, domChanged: false })
    expect(result.hint).toContain('不要重复点击')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it.each(['switch', 'abort', 'newer', 'sensitive', 'failed'])('页面已变化、接管、敏感或动作失败时不补读 %s', async mode => {
    vi.useFakeTimers()
    prepare()
    busy.mockReturnValue(true)
    const page = { url, title: '', snapshot: '另一份页面', refs: [] }
    if (mode === 'sensitive') rememberPageSnap('observation', { ...page, sensitive: true })
    const abort = new AbortController()
    let selected = 'observation'
    read.mockImplementationOnce(async () => {
      if (mode === 'newer') rememberPageSnap('observation', page)
      if (mode === 'switch') selected = 'other'
      if (mode === 'abort') abort.abort()
      return pause()
    })
    const pending = observeAfterClick('observation', { ok: mode !== 'failed' }, url, undefined, abort.signal, () => selected)
    const outcome = pending.catch((error: Error) => error.name)
    await vi.advanceTimersByTimeAsync(1600)
    if (mode === 'abort') expect(await outcome).toBe('AbortError')
    else await outcome
    expect(read).toHaveBeenCalledOnce()
  })
})

describe('点击切换标签', () => {
  it.each([true, false])('已切换时保留真实点击回执，跳过原页探测，ok=%s', async ok => {
    prepare()
    const receipt = ok ? { ok, dispatched: true } : { ok, dispatched: false, error: '未送达' }
    expect(await observeAfterClick('observation', receipt, 'https://example.com', undefined, undefined, () => 'child')).toEqual(receipt)
    expect(invoke).not.toHaveBeenCalled()
    expect(evaluate).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
  })
  it('导航探测中打开新标签时不再读取旧焦点或快照', async () => {
    prepare()
    let selected = 'observation'
    evaluate.mockImplementationOnce(async () => {
      selected = 'child'
      return { ready: false, busy: true, url: '' }
    })
    const result = await observeAfterClick('observation', { ok: true }, 'https://example.com', undefined, undefined, () => selected)
    expect(result).toEqual({ ok: true })
    expect(invoke).toHaveBeenCalledOnce()
    expect(evaluate).toHaveBeenCalledOnce()
    expect(read).not.toHaveBeenCalled()
  })
  it('同标签仍获取快照，取消不会因切换标签被吞掉', async () => {
    prepare()
    read.mockResolvedValue({ url: 'https://example.com', snapshot: '新目录' })
    const args = ['observation', { ok: true }, 'https://example.com', undefined] as const
    expect((await observeAfterClick(...args, undefined, () => 'observation')).snapshot).toBe('新目录')
    const abort = new AbortController()
    abort.abort()
    await expect(observeAfterClick(...args, abort.signal, () => 'child')).rejects.toMatchObject({ name: 'AbortError' })
    expect(read).toHaveBeenCalledOnce()
  })
})

describe('同页异步面板', () => {
  it.each([
    ['空面板受当前展开按钮控制', true],
    ['失去焦点', false],
    ['控件已折叠', false],
    ['面板位于隐藏区域', false],
    ['另一个面板', false],
    ['按钮不可见', false],
    ['没有加载标志', false],
  ] as const)('%s', async (variant, expected) => {
    const url = 'https://example.com/faq'
    const dom = new JSDOM(`<button aria-expanded="true" aria-controls="tip panel">详情</button>
      <div><section id="panel" aria-busy="true"></section></div>`, { url, runScripts: 'outside-only' })
    try {
      const doc = dom.window.document
      const button = doc.querySelector('button')!
      const panel = doc.getElementById('panel')!
      panel.getBoundingClientRect = () => new dom.window.DOMRect(10, 40, 300, 0)
      button.getBoundingClientRect = () => new dom.window.DOMRect(10, 10, 60, 30)
      if (variant !== '失去焦点') button.focus()
      if (variant === '控件已折叠') button.setAttribute('aria-expanded', 'false')
      if (variant === '面板位于隐藏区域') panel.parentElement!.hidden = true
      if (variant === '另一个面板') button.setAttribute('aria-controls', 'panel-old')
      if (variant === '按钮不可见') button.style.opacity = '0'
      if (variant === '没有加载标志') panel.removeAttribute('aria-busy')
      let now = 1000
      vi.spyOn(Date, 'now').mockImplementation(() => now)
      invoke.mockResolvedValue({ url })
      const probes: boolean[] = []
      evaluate.mockImplementation(async (_id: string, script: string) => {
        now += 300
        if (probes.length === 4) panel.removeAttribute('aria-busy')
        const result = dom.window.eval(script)
        probes.push(result.busy)
        return { ...result, ready: true }
      })
      const result = await waitForNavigation('panel', { from: url, timeout: 900, settleBusy: true })
      expect(probes).toEqual(expected ? [true, true, true, true, false] : [false, false, false])
      expect(result.busyCleared === true).toBe(expected)
    } finally { dom.window.close() }
  })
})

describe('动作回执的实际观测', () => {
  const url = 'https://example.com'
  const original = '- item "旧记录"\n- button "更多" [ref=e8]'
  const disabled = original + ' [disabled]'
  it('点击已派发和目标页面拒绝访问是两种事实', async () => {
    prepare()
    read.mockResolvedValueOnce({ url, snapshot: '- text "仅管理员开放"', httpStatus: 403 })
    const result = await observeAfterClick('observation', { ok: true }, url)
    expect(result).toMatchObject({ ok: true, httpStatus: 403 })
    expect(result.hint).toContain('blocked')
    expect(read).toHaveBeenCalledTimes(1)
  })
  const prepareMore = () => {
    prepare()
    rememberPageSnap('observation', { url, title: '', snapshot: original, refs: [] })
  }
  it.each(['正在查询，请稍候…', '加载中...', 'Loading…'])('新出现独立状态 %s 时等到正文，未重复发起点击', async marker => {
    prepareMore()
    const dom = new JSDOM('<p>' + marker + '</p>', { url, runScripts: 'outside-only' })
    try {
      const el = dom.window.document.querySelector('p')!
      el.getBoundingClientRect = () => ({ width: 200, height: 24 } as DOMRect)
      let polls = 0
      evaluate.mockImplementation(async (_id, script) => {
        if (!script.includes('document.readyState')) return ''
        if (script.includes(marker) && ++polls === 3) el.textContent = '正文'
        return { ...dom.window.eval(script), url }
      })
      read.mockResolvedValueOnce({ url, snapshot: '- text "' + marker + '"' }).mockResolvedValueOnce({ url, snapshot: '- text "正文"' })
      const result = await observeAfterClick('observation', { ok: true }, url)
      expect(result).toMatchObject({ ok:true, snapshot:'- text "正文"', busyCleared:true })
      expect(read).toHaveBeenCalledTimes(2)
      expect(polls).toBe(3)
    } finally { dom.window.close() }
  })
  it.each(['- text "长文内提到正在查询，请稍候…"', '- button "查询中" [ref=e2]', '- text "查询"'])('不轮询静态说明或操作标签 %#', async snapshot => {
    prepareMore()
    read.mockResolvedValueOnce({ url, snapshot })
    await observeAfterClick('observation', { ok: true }, url)
    expect(read).toHaveBeenCalledOnce()
  })
  it('持续显示文字占位时不能把占位当作结果', async () => {
    prepareMore()
    read.mockResolvedValue({ url, snapshot: '- text "正在查询，请稍候…"' })
    const result = await observeAfterClick('observation', { ok: true }, url)
    expect(result.busy).toBe(true)
    expect(result.busyCleared).toBeUndefined()
    expect(read).toHaveBeenCalledTimes(2)
  })
  it('只出现按钮禁用时，补一次只读观察并交回更新后的内容', async () => {
    prepareMore()
    read.mockResolvedValueOnce({ url, snapshot: disabled }).mockResolvedValueOnce({ url, snapshot: '- item "新记录"' })
    const result = await observeAfterClick('observation', { ok: true }, url)
    expect(result).toMatchObject({ ok: true, snapshot: '- item "新记录"', domChanged: true })
    expect(result.busyCleared).toBeUndefined()
    expect(read).toHaveBeenCalledTimes(2)
  })
  it('仍然禁用时提示不能断定业务完成，且不轮询到超时', async () => {
    prepareMore()
    read.mockResolvedValue({ url, snapshot: disabled })
    const result = await observeAfterClick('observation', { ok: true }, url)
    expect(result.hint).toContain('不要重复点击')
    expect(result.hint).not.toContain('已消失')
    expect(read).toHaveBeenCalledTimes(2)
  })
  it.each([
    { url, snapshot: disabled + '\n- item "新记录"' },
    { url, snapshot: original },
    { url, snapshot: disabled, busy: true },
    { url: url + '/other', snapshot: disabled },
    { url, snapshot: original.replace('更多', '更多 [disabled]') },
  ])('已有新内容、同内容、仍在加载或已跳转时不额外读页面 %#', async page => {
    prepareMore()
    read.mockResolvedValue(page)
    await observeAfterClick('observation', { ok: true }, url)
    expect(read).toHaveBeenCalledOnce()
  })
  it('补读之前用户停止任务或更换快照，不再读取', async () => {
    for (const abort of [false, true]) {
      prepareMore()
      const controller = new AbortController()
      read.mockImplementationOnce(async () => {
        if (abort) controller.abort()
        else rememberPageSnap('observation', { url: url + '/other', title: '', snapshot: '其他页面', refs: [] })
        return { url, snapshot: disabled }
      })
      const result = observeAfterClick('observation', { ok: true }, url, undefined, controller.signal)
      if (abort) await expect(result).rejects.toMatchObject({ name: 'AbortError' })
      else await result
      expect(read).toHaveBeenCalledOnce()
    }
  })

  it('已跳到新地址但列表仍忙时等正文到达，不误报同页更新', async () => {
    prepare()
    const url = 'https://example.com/list'
    let checks = 0
    evaluate.mockImplementation(async (_id: string, script: string) => script.includes('document.readyState')
      ? { url, ready: true, busy: ++checks < 6 } : '')
    read.mockImplementation(async () => ({ url, snapshot: checks < 6 ? '加载中' : '- item "完整列表"' }))
    const result = await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(result).toMatchObject({ navigated: true, snapshot: '- item "完整列表"' })
    expect(result.busyCleared).toBeUndefined()
    expect(checks).toBe(6)
    expect(read).toHaveBeenCalledOnce()
  })
  it('主动读页已知加载中时，首次探测已经就绪就立即返回，无需再次跳转', async () => {
    prepare()
    evaluate.mockResolvedValue({ url: 'https://example.com', ready: true, busy: false })
    expect((await waitForNavigation('observation', { from: 'https://example.com', settleBusy: 'pending' })).ok).toBe(true)
    expect(evaluate).toHaveBeenCalledOnce()
    expect(invoke).not.toHaveBeenCalled()
  })
  it.each([true, false])('隐藏且忙碌的文档只请求一次原生渲染，仍以新探测为准，渲染调用成功 %s', async ok => {
    prepare()
    const url = 'https://example.com/list'
    let reads = 0
    evaluate.mockImplementation(async () => ({ url, ready: true, needsPaint: true, busy: ++reads < 6 }))
    invoke.mockImplementation(async (command: string) => {
      if (command === 'browser_capabilities') return { renderPending: true }
      if (!ok) throw new Error('render unavailable')
      return { ok: true }
    })
    const result = await waitForNavigation('observation', { from: url, settleBusy: 'pending' })
    expect(result).toMatchObject({ ok: true, busyCleared: true })
    expect(reads).toBe(6)
    const operations = invoke.mock.calls.filter(([command]) => command !== 'browser_capabilities')
    expect(operations).toEqual([['browser_protocol', expect.objectContaining({ id: 'observation', op: 'render_pending', args: { url } })]])
  })
  it.each(['hidden', 'visible', 'switched', 'other URL'])('滚动后仅为同一隐藏页面请求一次渲染，随后再核对监听器结果 %s', async mode => {
    prepare()
    const page = 'https://example.com/list'
    const url = mode === 'other URL' ? page + '?tab=next' : page
    let count = 0
    evaluate.mockImplementation(async () => {
      count++
      return { url, ready:true, needsPaint:mode !== 'visible', busy:count === 2 }
    })
    invoke.mockImplementation(async command => command === 'browser_capabilities' ? { renderPending:true } : { ok:true })
    await waitForNavigation('observation', { from:page, settleBusy:'pending', afterScroll:true,
      currentBrowser:()=> mode === 'switched' && count ? 'new' : 'observation' })
    const paints = invoke.mock.calls.filter(([,args])=>args?.op === 'render_pending')
    expect(paints).toHaveLength(mode === 'hidden' ? 1 : 0)
    expect(count).toBe(mode === 'hidden' ? 3 : 1)
  })
  it('前台页面和不适用的页面不申请隐藏渲染', async () => {
    prepare()
    let busy = 3
    const url = 'https://example.com/list'
    evaluate.mockImplementation(async () => ({ url, ready: true, needsPaint: false, busy: --busy > 0 }))
    await waitForNavigation('observation', { from: url, settleBusy: 'pending' })
    expect(invoke).not.toHaveBeenCalled()
  })
  it('同页点击后的加载状态消失后才读取一次正文，不重放点击', async () => {
    prepare()
    let checks = 0
    evaluate.mockImplementation(async (_id: string, script: string) => {
      if (!script.includes('document.readyState')) return ''
      expect(script).toContain('aria-busy')
      return { url: 'https://example.com', ready: true, busy: ++checks <= 9 }
    })
    read.mockImplementation(async () => ({ url: 'https://example.com', snapshot: checks > 9 ? '- item "新待办"' : '加载中' }))
    const seen = await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(seen.snapshot).toContain('新待办')
    expect(seen).toMatchObject({ busyCleared: true, navigated: false, domChanged: true })
    expect(seen.hint).toContain('加载标记已消失')
    expect(seen.hint).toContain('只读')
    expect(checks).toBe(10)
    expect(read).toHaveBeenCalledTimes(1)
  })
  it.each([
    { url: 'https://example.com', busy: true, snapshot: '- status "更新中" [busy]' },
    { url: 'https://example.com', error: '快照已过期' },
    { url: 'https://example.com/profile', snapshot: '- heading "个人中心"' },
    { url: 'https://example.com', snapshot: '' },
  ])('加载标记消失后重新繁忙、读取失效、换页或无正文时不声称同页更新', async page => {
    prepare()
    let checks = 0
    evaluate.mockImplementation(async (_id: string, script: string) => !script.includes('document.readyState') ? ''
      : { url: 'https://example.com', ready: true, busy: ++checks === 1 })
    read.mockResolvedValue(page)
    const seen = await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(seen.busyCleared).toBeUndefined()
    expect(seen.hint || '').not.toContain('加载标记已消失')
  })
  it('永久忙碌时给出只读提示，原来已忙的页面不重复延长等待', async () => {
    prepare()
    evaluate.mockResolvedValue({ url: 'https://example.com', ready: true, busy: true })
    const page = { url: 'https://example.com', title: '', snapshot: '- status "还在加载" [busy]', busy: true, refs: [] }
    read.mockResolvedValue(page)
    const result = await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(result.busy).toBe(true)
    expect(result.busyCleared).toBeUndefined()
    expect(result.hint).toContain('不要重复点击')
    expect(evaluate.mock.calls.length).toBeLessThan(44)
    rememberPageSnap('observation', page)
    evaluate.mockClear()
    await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(evaluate.mock.calls.length).toBeLessThan(8)
  })
  it('等待时取消后不再读取或恢复引用', async () => {
    prepare()
    const controller = new AbortController()
    evaluate.mockImplementation(async () => {
      controller.abort()
      return { ready: true, url: 'https://example.com', busy: true }
    })
    await expect(observeAfterClick('observation', { ok: true }, 'https://example.com', undefined, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
  })
  it('重新编号但内容相同，不能报告 DOM 已改变', async () => {
    prepare()
    read.mockResolvedValue({ url: 'https://example.com', snapshot: '- checkbox "A" [ref=e999] [checked=false]' })
    const result = await observeAfterClick('observation', { ok: true }, 'https://example.com')
    expect(result.domChanged).toBe(false)
    expect(result.busyCleared).toBeUndefined()
    expect(result.hint).toContain('最新 ref')
    expect(result.hint).not.toContain('已更新')
  })
  it('checked 的真实变化仍能被识别', async () => {
    prepare()
    read.mockResolvedValue({ url: 'https://example.com', snapshot: '- checkbox "A" [ref=e999] [checked=true]' })
    expect((await observeAfterClick('observation', { ok: true }, 'https://example.com')).domChanged).toBe(true)
  })
  it('动作成功但读取失败，两种结果分开报告', async () => {
    prepare()
    read.mockResolvedValue({ error: 'CDP 绑定失败' })
    expect(await attachActionSnapshot('observation', { ok: true })).toMatchObject({ ok: true, snapshotError: 'CDP 绑定失败', snapshotStale: true })
  })
  it('文档失效后读取完整新页面，不再限定已经失效的旧 frame', async () => {
    prepare()
    read.mockResolvedValue({ url: 'https://example.com', snapshot: '- iframe "新课程"\n  - button "章节" [ref=e1001]' })
    const result = await attachActionSnapshot('observation', { ok: false, requiresRefresh: true }, 'old-frame')
    expect(read).toHaveBeenLastCalledWith('observation', expect.objectContaining({ frame: undefined, acted: false, maxFrames: 8 }))
    expect(result).toMatchObject({ snapshot: expect.stringContaining('e1001'), ok: false })
  })
})
