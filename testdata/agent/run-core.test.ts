import { describe, expect, it, vi } from 'vitest'
import { newRun, transitionRun, interruptRun, classifyFailure, assertBudget, DEFAULT_RUN_LIMITS, verifyOperation } from '../../src/services/agent/core/run'
import { createRunController } from '../../src/services/agent/core/controller'
import { pendingAgentApproval, requestAgentApproval } from '../../src/services/agent/agentApproval'
import { registerPackageWait } from '../../src/services/agent/websiteRuntime/submissionWait'
import { validateToolCall } from '../../src/services/agent/core/tools'
const setup = (previous?: ReturnType<typeof newRun>) => {
  let snapshot = newRun('run', 1, previous)
  const abort = new AbortController()
  const checkpoint = vi.fn(async () => undefined)
  const controller = createRunController({ run: snapshot, changed: value => { snapshot = value }, checkpoint, browserId: () => 'tab', signal: abort.signal })
  controller.state('running')
  return { controller, checkpoint, abort, read: () => snapshot }
}
const call = (id: string, name: string, args = {}) => ({ id, name, arguments: JSON.stringify(args) })

it.each(['home', 'external', 'stale', 'loading', 'other-tab', 'missing-snapshot'])('登录前中断只接受同标签已落地的本地入口 %s', async mode => {
  let state = newRun('old')
  const url = 'https://example.test/signin'
  let tab = 'start'
  const run = createRunController({ run: state, changed: value => { state = value }, checkpoint: async () => {},
    browserId: () => tab, signal: new AbortController().signal,
    browserReadScope: () => ({ url: mode === 'stale' ? 'https://elsewhere.test' : url, revision: 1 }) })
  run.state('running')
  await run.execute(call('enter', 'browser_click', { ref: 'e1' }), async () => {
    if (mode === 'other-tab') tab = 'next'
    return JSON.stringify({ ok: true, navigated: true, localShortcut: mode !== 'external',
      busy: mode === 'loading', url, snapshot: mode === 'missing-snapshot' ? '' : '登录表单' })
  })
  const resumed = newRun('next', 20, interruptRun(state))
  expect(resumed.needsObservation).toBe(true)
  expect(resumed.operations).toHaveLength(mode === 'home' ? 0 : 1)
})
describe('durable task lifecycle', () => {
  it.each(['browser_click', 'browser_click_text', 'browser_press', 'browser_set_checked', 'browser_package_act'])(
    '停止等待确认的 %s，只重新观察，不追查未发生的点击', async name => {
      const test = setup()
      const sessionId = 'stop-' + name
      const job = test.controller.execute(call('try', name, { action: 'click' }), async () => {
        const pending = requestAgentApproval({ sessionId, kind: 'submit', title: '模拟提交', signal: test.abort.signal })
        expect(pendingAgentApproval(sessionId)).toBeDefined()
        test.abort.abort()
        await pending
        throw Error('不应派发')
      })
      await expect(job).rejects.toMatchObject({ name: 'AbortError' })
      expect(pendingAgentApproval(sessionId)).toBeUndefined()
      expect(test.read().operations.at(-1)?.state).toBe('not_completed')
      const resumed = setup(test.read())
      expect(resumed.read().operations).toEqual([])
      expect(resumed.read().needsObservation).toBe(true)
      await resumed.controller.execute(call('page', 'browser_get_page'), async () => '{"ok":true,"snapshot":"原页面"}')
      expect(resumed.controller.beforeComplete()).toBeUndefined()
    })

  it('派发后的普通中止异常不能被当作取消确认', async () => {
    const test = setup()
    await expect(test.controller.execute(call('click', 'browser_click'), async () => {
      test.abort.abort()
      throw new DOMException('已停止', 'AbortError')
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(test.read().operations.at(-1)?.state).toBe('uncertain')
    expect(newRun('retry', 10, test.read()).operations).toHaveLength(1)
  })

  it('分别统计模型重试、并发工具的时间并集、等待视频和用户确认，保留估算预算', async () => {
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      const { controller: run, read } = setup()
      run.request(900)
      now = 30; run.request(900) // 同一轮网络重试
      now = 100; run.responseEnd(); run.usage(15, 720)
      now = 110; run.responseEnd() // 外层错误处理也可能再次触发
      now = 140; run.toolStart()
      now = 160; run.toolStart()
      now = 210; run.toolEnd()
      now = 220; run.state('waiting_video')
      now = 320; run.state('waiting_user')
      now = 400; run.state('running')
      now = 420; run.toolEnd()
      now = 450; run.request(1200)
      now = 490; run.responseEnd(); run.usage(25)
      now = 600; await run.finish('completed')
      expect(read().usage).toMatchObject({
        modelMs: 140, toolMs: 100, userWaitMs: 80, videoWaitMs: 100,
        requests: 3, inputTokens: 3000, outputTokens: 40, reportedRequests: 1, reportedInputTokens: 720,
      })
    } finally { clock.mockRestore() }
  })
  it.each(['abort', 'fail', 'finish'])('未结束请求在 %s 时只计时一次，不虚构用量回执', async end => {
    let now = 10
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      const { controller: run, read, abort } = setup()
      run.request(800)
      run.usage(1, NaN)
      now = 25
      if (end === 'abort') abort.abort()
      else if (end === 'fail') run.fail(new Error('network'))
      else await run.finish('blocked')
      now = 60; run.responseEnd()
      expect(read().usage.modelMs).toBe(15)
      expect(read().usage.reportedRequests).toBeUndefined()
      expect(read().usage.reportedInputTokens).toBeUndefined()
    } finally { clock.mockRestore() }
  })
  it('点击弹出新标签时，旧标签回执不能变成新标签的操作依据', async () => {
    let current = 'list'
    let snapshot = newRun('list-popup')
    const controller = createRunController({ run: snapshot, browserId: () => current, changed: value => { snapshot = value },
      signal: new AbortController().signal, checkpoint: async () => undefined })
    controller.state('running')
    const receipt = await controller.execute(call('open', 'browser_click', { ref: 'e2' }), async () => {
      current = 'detail'
      return JSON.stringify({ ok: true, snapshot: '未处理 4 份 [ref=e2]', refs: ['e2'], busyCleared: true, hint: '用旧 ref' })
    })
    expect(JSON.parse(receipt)).toMatchObject({ ok: true, tabChanged: true })
    expect(JSON.parse(receipt)).not.toHaveProperty('busyCleared')
    expect(receipt).not.toContain('未处理 4 份')
    expect(snapshot).toMatchObject({ browserId: 'detail', needsObservation: true })
    expect(snapshot.observation).toBeUndefined()
    const click = vi.fn(async () => '{"ok":true}')
    await controller.execute(call('stale', 'browser_click', { ref: 'e2' }), click)
    expect(click).not.toHaveBeenCalled()
    await controller.execute(call('verify', 'browser_get_page'), async () => '{"snapshot":"编号"}')
    expect(snapshot.observation?.browserId).toBe('detail')
    expect(snapshot.needsObservation).toBe(false)
  })
  it('counts successful tab and status tools once and enforces the same budget as ordinary tools', async () => {
    let snapshot = newRun('tabs')
    let current = 'detail'
    const select = vi.fn(async (id: string) => {
      if (id !== 'list') return false
      current = id
      return true
    })
    const controller = createRunController({
      run: snapshot, changed: value => { snapshot = value }, checkpoint: async () => undefined,
      browserId: () => current, browserTabs: () => ['detail', 'list'], selectBrowser: select,
      signal: new AbortController().signal, limits: { ...DEFAULT_RUN_LIMITS, tools: 3 },
    })
    controller.state('running')
    const dispatch = vi.fn(async () => '{"ok":true,"snapshot":"current list"}')
    const invoke = (name: string, args = {}) => controller.execute(call(name, name, args), dispatch)
    expect(JSON.parse(await invoke('browser_select_tab', { browser_id:'foreign' })).ok).toBe(false)
    expect(snapshot.usage).toMatchObject({ tools:0, rejectedTools:1, failures:1 })
    expect(JSON.parse(await invoke('browser_select_tab', { browser_id:'list' })).ok).toBe(true)
    expect(snapshot).toMatchObject({ browserId:'list', needsObservation:true, usage:{ tools:1, failures:1 } })
    const status = JSON.parse(await invoke('browser_run_status'))
    expect(status.run.usage.tools).toBe(2)
    expect(status.run.needsObservation).toBe(true)
    await invoke('browser_get_page')
    expect(snapshot.usage.tools).toBe(3)
    expect(snapshot.usage.hostCommands).toBeUndefined()
    expect(snapshot.trace.filter(row => row.event === 'tool').map(row => row.tool))
      .toEqual(['browser_select_tab', 'browser_run_status', 'browser_get_page'])
    expect(snapshot.needsObservation).toBe(false)
    await expect(invoke('browser_select_tab', { browser_id:'list' })).rejects.toThrow('预算')
    expect(select).toHaveBeenCalledTimes(2)
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('counts stalled website results without failing a valid observation or counting nested calls', async () => {
    const { controller, read } = setup()
    const name = 'browser_site_demo__catalog'
    const invoke = (id: string, noProgress: boolean) => controller.execute(call(id, name), async () =>
      JSON.stringify({ ok: true, observed: true, read_only: true, result: { noProgress } }))
    const receipt = JSON.parse(await invoke('empty', true))
    expect(receipt).toMatchObject({ observation_id: 'empty', recovery: { code: 'no_progress' }, ok: true })
    await controller.execute(call('query', 'browser_package_read', { action: 'query' }), async () => '{"ok":true}')
    await controller.execute(call('todo', 'browser_todo'), async () => '{"ok":true}')
    expect(read().usage).toMatchObject({ noProgress: 1, failures: 0 })
    expect(JSON.parse(await invoke('again', true)).recovery.hint).toContain('不要重复')
    expect(read().usage.noProgress).toBe(2)
    await invoke('found', false)
    expect(read().usage.noProgress).toBe(0)
    controller.dispose()
  })
  it('alternating page reads and searches converge without promoting a search to a verified observation', async () => {
    const { controller, read } = setup()
    for (let i = 0; i < 9; i++) {
      controller.roundStart()
      const search = i % 2 === 0
      const row = search ? { ok: true, url: 'https://demo.test', hits: [], matchCount: 0 } : { snapshot: '相同的正文' }
      const result = JSON.parse(await controller.execute(call('x' + i, search ? 'browser_find' : 'browser_get_page',
        search ? { query: '词语' } : {}), async () => JSON.stringify(row)))
      if (search) expect(result.observation_id).toBeUndefined()
      if (i >= 5) expect(result.recovery).toMatchObject({ code: 'repeated_observation', period: 2 })
      expect(controller.repeatedReadLimit()).toBe(i === 8)
    }
    expect(read().observation?.id).toBe('x7')
    expect(read().usage).toMatchObject({ failures: 0, tools: 9 })
    expect(JSON.stringify(read())).not.toMatch(/词语|相同的正文/)
    // A useful second request in the final batch must still run.
    await controller.execute(call('new', 'browser_find', { query: '其他' }),
      async () => '{"ok":true,"url":"https://demo.test","hits":[],"matchCount":0}')
    expect(controller.repeatedReadLimit()).toBe(false)
    controller.dispose()
  })

  it.each(['batch', 'offset', 'changed', 'busy', 'protected', 'real-wait', 'new-result'])(
    'progress, genuine waits and a large single batch never consume repeated round budget (%s)', async mode => {
      const { controller } = setup()
      for (let i = 0; i < 12; i++) {
        if (mode !== 'batch' || i === 0) controller.roundStart()
        const query = { query: '项', offset: mode === 'offset' ? i : 0 }
        const data = { ok: true, url: 'https://demo.test', busy: mode === 'busy', protectedSnapshot: mode === 'protected',
          hits: [{ line: 1, text: mode === 'changed' ? String(i) : '正文' }], matchCount: mode === 'new-result' ? i + 1 : 1 }
        await controller.execute(call('read-' + i, 'browser_find', query), async () => JSON.stringify(data))
        if (mode === 'real-wait') await controller.execute(call('wait-' + i, 'browser_wait'), async () => '{"ok":true}')
        expect(controller.repeatedReadLimit()).toBe(false)
      }
      controller.dispose()
    })

  it.each([1, 2, 3])('按实际证据识别周期为 %i 的只读循环，不把提醒记成工具失败或完成', async period => {
    const { controller, read } = setup()
    const names = ['browser_site_demo__catalog', 'browser_get_page', 'browser_site_demo__list_homework']
    const signals: number[] = []
    for (let i = 0; i < 12; i++) {
      const name = names[i % period]!
      const data = name === 'browser_get_page'
        ? { ok: true, snapshot: '[ref=e' + i + '] same row' }
        : { ok: true, read_only: true, observed: true, observed_at: i, observation_id: 'old-' + i,
            result: { status: 'listed', items: [{ id: 1, title: 'private-title' }] } }
      const args = i % 2 ? { kind: 'all', offset: 0 } : { offset: 0, kind: 'all' }
      const out = JSON.parse(await controller.execute(call('op-' + i, name, args), async () => JSON.stringify(data)))
      if (out.recovery) {
        signals.push(i + 1)
        expect(out).toMatchObject({ ok: true, recovery: { code: 'repeated_observation', period } })
        expect(out.observation_id).toBe('op-' + i)
      }
    }
    expect(signals[0]).toBe(period * 3)
    expect(read().usage).toMatchObject({ tools: 12, failures: 0, repeatedObservations: signals.length })
    expect(read().status).toBe('running')
    expect(JSON.stringify(read())).not.toContain('private-title')
    controller.dispose()
  })

  it.each(['pages', 'changed', 'status', 'revision', 'waiting', 'pending', 'media', 'refresh', 'unknown', 'verification', 'switched'])(
    '只读提示不影响有进展、等待或证据不足的场景 %s', async mode => {
      const { controller, read } = setup()
      if (mode === 'verification') {
        await controller.execute(call('uncertain', 'browser_click'), async () => { throw Error('timeout') }).catch(() => {})
      }
      for (let i = 0; i < 10; i++) {
        if (mode === 'switched' && i % 2 === 0) {
          await controller.execute(call('nav' + i, 'browser_navigate'), async () => '{"ok":true}')
        }
        const result = {
          items: [{ id: mode === 'changed' ? i : 1, status: mode === 'status' ? String(i) : 'unsubmitted' }],
          next_offset: mode === 'pages' ? i : 0,
          ...(mode === 'waiting' && { waiting: true }),
          ...(mode === 'pending' && { status: 'pending' }),
          ...(mode === 'media' && { watching: true }),
        }
        const out = JSON.parse(await controller.execute(call('r' + i, 'browser_site_demo__catalog', { refresh: mode === 'refresh' }),
          async () => JSON.stringify({ ok: true, read_only: mode !== 'unknown', observed: true,
            repository: { id: 'demo', revision: mode === 'revision' ? 'r' + Math.floor(i / 2) : 'x' }, result })))
        expect(out.recovery).toBeUndefined()
      }
      expect(read().usage.repeatedObservations || 0).toBe(0)
      controller.dispose()
    })

  it('点击加载后重新读到相同条目时标明内容已复核，查找和滚动没有带来新内容时提示收敛', async () => {
    const { controller, read } = setup()
    const page = (id: string, name: string, fields = {}) => controller.execute(call(id, name), async () =>
      JSON.stringify({ ok: true, url: 'https://example.com', snapshot: '- heading "两条" [ref=e1]\n- item "甲"\n- item "乙"', ...fields }))
    await page('load', 'browser_click', { domChanged: true, busyCleared: true })
    const checked = JSON.parse(await page('observe', 'browser_get_page'))
    expect(checked.hint).toContain('与操作后相同')
    expect(checked.hint).toContain('2 条')
    expect(checked.recovery).toBeUndefined()
    await controller.execute(call('find', 'browser_find'), async () => '{"ok":true,"hits":[]}')
    const again = JSON.parse(await page('scroll', 'browser_scroll', { snapshot: '- heading "两条" [ref=e24]\n- item "甲"\n- item "乙"' }))
    expect(again.recovery).toMatchObject({ code: 'repeated_observation', period: 1 })
    expect(again.recovery.hint).toContain('相同')
    expect(read().usage).toMatchObject({ failures: 0, repeatedObservations: 1, tools: 4 })
    expect(read().observation?.id).toBe('observe')
    expect(JSON.stringify(read())).not.toContain('两条')
    expect(JSON.parse(await page('new', 'browser_get_page', { snapshot: '- item "丙"' })).recovery).toBeUndefined()
    controller.dispose()
  })
  it('点了但内容未改变时不能当作目标已加载或写入成功', async () => {
    const { controller } = setup()
    const run = async (name: string) => JSON.parse(await controller.execute(call(name, name), async () =>
      JSON.stringify({ ok: true, url: 'https://example.com', domChanged: false, snapshot: '- button "展开" [ref=e2]' })))
    await run('browser_get_page')
    await run('browser_click')
    const page = await run('browser_get_page')
    expect(page.recovery.code).toBe('repeated_observation')
    expect(page.recovery.hint).toContain('不能据此')
    expect(page.hint).toBeUndefined()
    expect(page.finished).toBeUndefined()
    controller.dispose()
  })
  it.each(['reload', 'busy', 'truncated', 'revision', 'loader', 'frame', 'submit', 'refresh', 'changed', 'verify'])(
    '跨操作快照对比不跨过 %s', async mode => {
      let revision = 1
      const controller = createRunController({ run: newRun('compare'), changed: () => {}, checkpoint: async () => {},
        browserId: () => 'tab', browserReadScope: () => ({ revision, url: 'https://example.com' }), signal: new AbortController().signal })
      controller.state('running')
      const page = async (name: string, fields = {}, args = {}) => JSON.parse(await controller.execute(call(name, name, args), async () =>
        JSON.stringify({ ok: true, url: 'https://example.com', loaderId: 'doc', snapshot: '- item "甲"', ...fields })))
      await page('browser_get_page')
      await page('browser_click', { domChanged: false, busy: mode === 'busy', snapshotTruncated: mode === 'truncated',
        loaderId: mode === 'loader' ? 'other' : 'doc', frames: mode === 'frame' ? [{ loaderId: 'child2' }] : [] },
        mode === 'submit' ? { effect: 'submit' } : {})
      if (mode === 'revision') revision++
      if (mode === 'reload') await page('browser_reload')
      if (mode === 'verify') await page('browser_wait')
      const checked = await page('browser_get_page', mode === 'changed' ? { snapshot: '- item "乙"' } : {}, { refresh: mode === 'refresh' })
      expect(checked.recovery).toBeUndefined()
      controller.dispose()
    })

  it('同一地址重新加载、用户接管以及过期快照都要中断重复序列', async () => {
    let revision = 0
    const controller = createRunController({ run: newRun('scope'), changed: () => {}, checkpoint: async () => {},
      browserId: () => 'tab', browserReadScope: () => ({ revision, url: 'https://example.com' }), signal: new AbortController().signal })
    controller.state('running')
    const query = async (loaderId: string, snapshotStale = false) => JSON.parse(await controller.execute(
      call('read', 'browser_get_page'), async () => JSON.stringify({ ok: true, snapshot: 'row A', loaderId, snapshotStale })))
    await query('first'); await query('first')
    expect((await query('second')).recovery).toBeUndefined()
    await query('second')
    revision++
    expect((await query('second')).recovery).toBeUndefined()
    await query('second')
    expect((await query('second', true)).recovery).toBeUndefined()
    expect((await query('second')).recovery).toBeUndefined()
    controller.dispose()
  })

  it('常规回合不发送运行计数，接近上限或恢复未核验操作时才提示', () => {
    const { controller } = setup()
    expect(controller.context()).toBe('')
    controller.request(DEFAULT_RUN_LIMITS.inputTokens * 0.8)
    expect(controller.context()).toContain('"remaining":{"inputTokens":400000}')
    controller.dispose()
    const previous = newRun('past')
    previous.operations.push({ id: 'pending-action', tool: 'browser_click', state: 'pending', browserId: 'tab', at: 1, sequence: 1 })
    const resumed = setup(previous)
    expect(resumed.controller.context()).toContain('pending-action')
    resumed.controller.dispose()
  })

  it('excludes only the host journal writes from package time and resumes after a failed save', async () => {
    const test = setup()
    const order: string[] = []
    const unregister = registerPackageWait('tab', {
      signal: test.abort.signal, pause: () => order.push('pause'), resume: () => order.push('resume'),
    })
    try {
      test.checkpoint.mockImplementation(async () => { order.push('save'); return undefined })
      const act = vi.fn(async () => { order.push('click'); return '{"ok":true}' })
      await test.controller.execute(call('first', 'browser_package_act'), act)
      expect(order).toEqual(['pause', 'save', 'resume', 'click', 'pause', 'save', 'resume'])
      test.controller.request(1)
      expect(test.read().usage.actionCheckpoints).toBe(2)
      expect(test.read().usage.actionCheckpointMs).toBeGreaterThanOrEqual(0)
      expect(test.controller.context()).toBe('')
      test.checkpoint.mockRejectedValueOnce(new Error('disk full'))
      await expect(test.controller.execute(call('second', 'browser_package_act'), act)).rejects.toThrow('disk full')
      expect(order.slice(-2)).toEqual(['pause', 'resume'])
      expect(act).toHaveBeenCalledTimes(1)
      expect(test.read().usage.actionCheckpoints).toBe(3)
    } finally { unregister(); test.controller.dispose() }
  })
  it('does not carry a completed model response into the next run as an uncertain browser click', async () => {
    const test = setup()
    const generate = call('generate', 'browser_package_act', { action: 'service', service_op: 'model.generate' })
    await test.controller.execute(generate, async () => JSON.stringify({ ok: true, text: 'incomplete answer' }))
    expect(test.checkpoint).toHaveBeenCalledTimes(2)
    expect(test.read().operations[0].state).toBe('verified')
    expect(newRun('next', 2, test.read()).operations).toEqual([])
    await test.controller.execute(call('click', 'browser_package_act', { action: 'click' }), async () => '{"ok":true}')
    expect(newRun('after-click', 3, test.read()).operations).toMatchObject([{ state: 'uncertain' }])
    test.controller.dispose()
  })
  it('分批入库失败时按原批次续传，不要求核对网页', async () => {
    const { controller } = setup()
    const receipt = { result_id: 'batch', remaining: 1, complete: false }
    const response = await controller.execute(call('save', 'save_questions'), async () => JSON.stringify(receipt))
    expect(JSON.parse(response).recovery.hint).toContain('原 result_id')
    expect(JSON.parse(response).recovery.hint).not.toContain('页面')
    controller.dispose()
  })
  it('live validation rejects unavailable or invalid actions before creating an uncertain operation', async () => {
    let snapshot = newRun('run')
    const act = vi.fn(async () => '{"ok":true}')
    const prepareBrowser = vi.fn(async () => 'tab')
    const controller = createRunController({ run: snapshot, changed: value => { snapshot = value }, checkpoint: async () => {},
      browserId: () => 'tab', prepareBrowser, signal: new AbortController().signal,
      validateTool: call => validateToolCall([], call) })
    controller.state('running')
    expect(JSON.parse(await controller.execute(call('unloaded', 'browser_type'), act))).toMatchObject({ ok: false, reason: 'invalid', dispatched: false })
    expect(snapshot.operations).toEqual([])
    expect(act).not.toHaveBeenCalled()
    expect(prepareBrowser).not.toHaveBeenCalled()
    expect(newRun('resume', 2, snapshot).operations).toEqual([])
    controller.dispose()
  })
  it('records the course landing snapshot as a current-tab observation only after verified entry', async () => {
    const test = setup()
    const open = (id: string, opened: boolean) => test.controller.execute(call(id, 'browser_site_academy__open'), async () => JSON.stringify({
      ok: true, observed: opened, snapshot: '- link "章节" [ref=e1]',
    }))
    expect(JSON.parse(await open('unverified', false)).observation_id).toBeUndefined()
    expect(test.read().observation).toBeUndefined()
    expect(JSON.parse(await open('verified', true))).toMatchObject({ observation_id: 'verified', observed_browser_id: 'tab' })
    expect(JSON.parse(await test.controller.execute(call('finish', 'browser_finish', { status: 'done' }), async () => '{"ok":true}')).ok).toBe(true)
  })
  it.each(['completed', 'blocked'] as const)('failed %s checkpoint can transition to failure and be resumed', async status => {
    const test = setup()
    test.checkpoint.mockRejectedValueOnce(new Error('storage locked'))
    await expect(test.controller.finish(status)).rejects.toThrow('storage locked')
    expect(test.read().status).toBe('running')
    expect(test.read().trace.some(item => item.code === status)).toBe(false)
    test.controller.fail(new Error('storage locked'))
    expect(test.read().status).toBe('failed')
    expect(newRun('resume', 2, test.read()).needsObservation).toBe(true)
  })
  it('completion is acknowledged only after storage and stays terminal afterwards', async () => {
    const test = setup(); let release!: () => void
    test.checkpoint.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const done = vi.fn()
    const job = test.controller.finish('completed').then(done)
    await Promise.resolve(); expect(done).not.toHaveBeenCalled()
    release(); await job
    expect(test.read().status).toBe('completed')
    test.controller.state('running'); expect(test.read().status).toBe('completed')
  })
  it('takeover during completion storage wins over a late acknowledgement', async () => {
    const test = setup(); let release!: () => void
    test.checkpoint.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const job = test.controller.finish('completed')
    test.abort.abort(); release()
    await expect(job).rejects.toMatchObject({ name: 'AbortError' })
    expect(test.read().status).toBe('interrupted')
  })
  it('wait is not completion, terminal runs cannot be revived by late events', () => {
    const run = newRun('id'); transitionRun(run, 'running'); transitionRun(run, 'waiting_video')
    expect(run.status).toBe('waiting_video')
    const interrupted = interruptRun(run); expect(transitionRun(interrupted, 'running')).toBe(false)
    expect(interrupted.status).toBe('interrupted')
    transitionRun(run, 'running'); transitionRun(run, 'completed'); expect(transitionRun(run, 'waiting_video')).toBe(false)
  })
  it('does not send an action until its encrypted checkpoint is acknowledged', async () => {
    const test = setup(); let release!: () => void
    test.checkpoint.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const act = vi.fn(async () => '{"ok":true}')
    const job = test.controller.execute(call('submit', 'browser_click', { ref: 'e1' }), act)
    await Promise.resolve(); expect(act).not.toHaveBeenCalled(); expect(test.read().operations[0].state).toBe('pending')
    release(); await job; expect(act).toHaveBeenCalledOnce(); expect(test.read().operations[0].state).toBe('dispatched')
  })
  it('failed storage prevents dispatch and does not create an uncertain action', async () => {
    const test = setup(); test.checkpoint.mockRejectedValueOnce(new Error('storage locked'))
    const act = vi.fn()
    await expect(test.controller.execute(call('op', 'browser_click'), act)).rejects.toThrow('storage locked')
    expect(act).not.toHaveBeenCalled(); expect(test.read().operations).toEqual([])
  })
  it('模型请求失败不会生成需要网页核对的操作，批量编辑仍保存前后检查点', async () => {
    const test = setup()
    const generate = call('model', 'browser_package_act', { action: 'service', service_op: 'model.generate' })
    await expect(test.controller.execute(generate, async () => { throw new Error('HTTP 409') })).rejects.toThrow('HTTP 409')
    expect(test.read().operations).toEqual([])
    test.checkpoint.mockClear()
    const edit = call('group', 'browser_package_act', { action: 'edit', edits: [{ selector: '#a' }, { selector: '#b' }] })
    const result = await test.controller.execute(edit, async () => {
      expect(test.read().operations[0].state).toBe('pending')
      expect(test.checkpoint).toHaveBeenCalledOnce()
      return JSON.stringify({ ok: true, dispatched: true, applied: 2 })
    })
    expect(JSON.parse(result).applied).toBe(2)
    expect(test.checkpoint).toHaveBeenCalledTimes(2)
    expect(test.read().operations[0].state).toBe('dispatched')
    test.controller.dispose()
  })
  it('a lost submission response cannot be repeated until a fresh page receipt is checked', async () => {
    const test = setup(); const act = vi.fn(async () => '{"ok":true}')
    await expect(test.controller.execute(call('submit', 'browser_click'), async () => { throw new Error('network') })).rejects.toThrow()
    const blocked = JSON.parse(await test.controller.execute(call('again', 'browser_click'), act))
    expect(blocked.reason).toBe('verification_required'); expect(act).not.toHaveBeenCalled()
    expect(JSON.parse(await test.controller.execute(call('verify', 'browser_verify_operation', { operation_id: test.read().operations[0].id, observation_id: 'old', outcome: 'completed', evidence: 'receipt' }), act)).ok).toBe(false)
    const page = JSON.parse(await test.controller.execute(call('fresh', 'browser_get_page'), async () => '{"ok":true,"snapshot":"submitted"}'))
    expect(page.observation_id).toBe('fresh')
    expect(JSON.parse(await test.controller.execute(call('verify2', 'browser_verify_operation', { operation_id: test.read().operations[0].id, observation_id: 'fresh', outcome: 'completed', evidence: 'page shows submitted' }), act)).ok).toBe(true)
    expect(test.read().operations[0].state).toBe('verified')
    expect(test.read().usage).toMatchObject({ tools:3, rejectedTools:2 })
    expect(test.read().trace.filter(row => row.event === 'tool').map(row => row.tool))
      .toEqual(['browser_click', 'browser_get_page', 'browser_verify_operation'])
    expect(act).not.toHaveBeenCalled()
  })
  it.each(['saved', 'busy', 'timed-out', 'stale', 'failed', 'changed-page', 'expired'])(
    '接管中断写入后恢复，必须在同一页面取得有效的新证据 %s', async mode => {
      const original = setup()
      let writes = 0
      await expect(original.controller.execute(call('save', 'browser_click'), async () => {
        writes++
        original.abort.abort()
        return '{"ok":true}'
      })).rejects.toThrow()
      const recovered = JSON.parse(JSON.stringify(original.read()))
      let run = newRun('restore', Date.now(), recovered)
      const operation = run.operations[0]
      expect(operation.state).toBe('uncertain')
      let scope = 'list#1'
      const controller = createRunController({ run, browserReadScope: () => ({ revision: 1, url: scope }), browserId: () => 'tab',
        changed: next => { run = next }, signal: new AbortController().signal, checkpoint: async () => undefined })
      controller.state('running')
      const repeat = vi.fn(async () => { writes++; return '{"ok":true}' })
      const verify = (id: string) => controller.execute(call('verify', 'browser_verify_operation', {
        operation_id: operation.id, observation_id: id, outcome: 'completed', evidence: '卡片显示已保存',
      }), repeat)
      await controller.execute(call('retry', 'browser_click'), repeat)
      const read = (id: string, patch = {}) => controller.execute(call(id, 'browser_get_page'),
        async () => JSON.stringify({ snapshot: '卡片显示已保存', ...patch }))
      await read('current')
      if (mode === 'changed-page') scope = 'list#2'
      if (mode === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_001)
      try {
        if (['busy', 'stale', 'failed', 'timed-out'].includes(mode)) {
          const latest = JSON.parse(await read('latest', { busy: mode === 'busy', snapshotStale: mode === 'stale',
            ok: mode !== 'failed', pageLoadTimedOut: mode === 'timed-out', observation_id: 'latest', observed_at: Date.now() }))
          expect(latest.observation_id).toBeUndefined()
          expect(JSON.parse(await verify('latest')).ok).toBe(false)
        }
        expect(JSON.parse(await verify('current')).ok).toBe(mode === 'saved')
        expect(run.operations[0].state).toBe(mode === 'saved' ? 'verified' : 'uncertain')
        expect(writes).toBe(1)
        expect(repeat).not.toHaveBeenCalled()
        expect(JSON.stringify(run)).not.toContain('卡片')
      } finally { vi.restoreAllMocks(); controller.dispose(); original.controller.dispose() }
    })
  it('回执乱序时旧观察不能覆盖最新观察用于恢复核验', async () => {
    const test = setup()
    await test.controller.execute(call('save', 'browser_click'), async () => '{"ok":false,"dispatched":true}')
    let resolve!: (value: string) => void
    const first = test.controller.execute(call('first', 'browser_get_page'), () => new Promise<string>(done => { resolve = done }))
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    await test.controller.execute(call('second', 'browser_get_page'), async () => '{"snapshot":"仍在加载","busy":true}')
    resolve('{"snapshot":"过时的已保存"}')
    expect(JSON.parse(await first).observation_id).toBeUndefined()
    expect(test.read().observation).toBeUndefined()
    expect(test.read().needsObservation).toBe(true)
    expect(test.read().operations[0].state).toBe('uncertain')
  })
  it('重用运行编号时，读页不能改写旧操作或提前解锁重复点击', async () => {
    const before = setup()
    await before.controller.execute(call('action', 'browser_click'), async () => '{"ok":true}')
    const test = setup(interruptRun(before.read()))
    const original = test.read().operations[0]
    const read = await test.controller.execute(call('read', 'browser_get_page'), async () => '{"snapshot":"已提交"}')
    expect(JSON.parse(read).pendingOperations[0].id).toBe(original.id)
    expect(test.read().operations).toEqual([original])
    const repeat = vi.fn(async () => '{"ok":true}')
    expect(JSON.parse(await test.controller.execute(call('retry', 'browser_click'), repeat)).ok).toBe(false)
    expect(repeat).not.toHaveBeenCalled()
    test.controller.dispose()
  })

  it.each(['done', 'throw', 'storage'])('恢复后处理弹窗遇到同名操作，不覆盖或删除待核验记录 %s', async mode => {
    const before = setup()
    await before.controller.execute(call('first', 'browser_click'), async () => '{"ok":true}')
    const test = setup(interruptRun(before.read()))
    const original = test.read().operations[0]
    if (mode === 'storage') test.checkpoint.mockRejectedValueOnce(new Error('storage'))
    const dialog = test.controller.execute(call('answer', 'browser_dialog', { action: 'dismiss' }), async () => {
      if (mode === 'throw') throw new Error('throw')
      return '{"ok":true}'
    })
    if (mode === 'done') await dialog
    else await expect(dialog).rejects.toThrow(mode)
    expect(test.read().operations[0]).toEqual(original)
    if (mode === 'storage') expect(test.read().operations).toHaveLength(1)
    else {
      expect(test.read().operations[1].id).not.toBe(original.id)
      expect(test.read().operations[1].state).toBe(mode === 'done' ? 'dispatched' : 'uncertain')
    }
    test.controller.dispose()
  })
  it('restart requires a new observation and re-verification, without replaying old refs', async () => {
    const before = setup(); await before.controller.execute(call('op', 'browser_click'), async () => '{"ok":true}')
    const test = setup(interruptRun(before.read())); const act = vi.fn(async () => '{"ok":true}')
    expect(JSON.parse(await test.controller.execute(call('again', 'browser_click'), act)).ok).toBe(false)
    await test.controller.execute(call('fresh', 'browser_get_page'), async () => '{"ok":true,"snapshot":"unsent form"}')
    const verified = JSON.parse(await test.controller.execute(call('verify', 'browser_verify_operation', { operation_id: test.read().operations[0].id, observation_id: 'fresh', outcome: 'not_completed', evidence: 'still unsent' }), act))
    expect(verified, verified.error).toMatchObject({ ok: true, outcome: 'not_completed' })
    await test.controller.execute(call('retry', 'browser_click'), act)
    expect(act).toHaveBeenCalledOnce()
  })
  it('old observations in the same millisecond and other tabs cannot verify operations', () => {
    const run = newRun('id'); run.observation = { id: 'old', browserId: 'tab', at: 1, sequence: 1 }
    run.operations.push({ id: 'op', tool: 'browser_click', browserId: 'tab', at: 1, sequence: 2, state: 'uncertain' })
    expect(verifyOperation(run, 'op', 'tab', 'completed', 'old')).toBe(false)
    run.observation = { id: 'fresh', browserId: 'other', at: 2, sequence: 3 }
    expect(verifyOperation(run, 'op', 'other', 'completed', 'fresh')).toBe(false)
    run.operations[0].browserId = ''
    expect(verifyOperation(run, 'op', 'other', 'completed', 'fresh')).toBe(false)
  })
  it('stamps page observation ownership and time itself instead of trusting returned fields', async () => {
    const test = setup()
    const result = JSON.parse(await test.controller.execute(call('page', 'browser_get_page'), async () => JSON.stringify({
      ok: true, snapshot: 'current page', observation_id: 'forged', observed_browser_id: 'other', observed_at: 0,
    })))
    expect(result.observation_id).toBe('page')
    expect(result.observed_browser_id).toBe('tab')
    expect(result.observed_at).toBe(test.read().observation?.at)
    expect(result.observed_at).toBeGreaterThan(0)
  })
  it('binds the first action to its created tab before saving or dispatching, even when it throws', async () => {
    let browserId = ''
    let snapshot = newRun('first')
    const checkpoint = vi.fn(async () => { expect(snapshot.operations[0].browserId).toBe('created-tab') })
    const controller = createRunController({ run: snapshot, changed: value => { snapshot = value }, checkpoint,
      browserId: () => browserId, prepareBrowser: async () => (browserId = 'created-tab'), signal: new AbortController().signal })
    controller.state('running')
    await expect(controller.execute(call('first', 'browser_click'), async target => {
      expect(checkpoint).toHaveBeenCalledOnce(); expect(target).toBe('created-tab')
      throw new Error('response lost')
    })).rejects.toThrow('response lost')
    expect(snapshot.operations[0]).toMatchObject({ browserId: 'created-tab', state: 'uncertain' })
    browserId = 'unrelated-tab'
    await controller.execute(call('new-page', 'browser_get_page'), async () => '{"snapshot":"other page"}')
    expect(JSON.parse(await controller.execute(call('verify', 'browser_verify_operation', {
      operation_id: snapshot.operations[0].id, observation_id: 'new-page', outcome: 'completed', evidence: 'receipt on other tab',
    }), vi.fn())).ok).toBe(false)
  })
  it('does not dispatch actions without a confirmed target or when the tab changes during storage', async () => {
    let browserId = ''
    let snapshot = newRun('target')
    const controller = createRunController({ run: snapshot, changed: value => { snapshot = value },
      browserId: () => browserId, signal: new AbortController().signal, checkpoint: async () => { browserId = 'other' } })
    controller.state('running')
    const act = vi.fn(async () => '{"ok":true}')
    expect(JSON.parse(await controller.execute(call('missing', 'browser_click'), act)).ok).toBe(false)
    expect(snapshot.operations).toEqual([])
    browserId = 'target'
    await expect(controller.execute(call('changed', 'browser_click'), act)).rejects.toThrow('标签页已改变')
    expect(snapshot.operations[0]).toMatchObject({ browserId: 'target', state: 'not_completed' })
    expect(act).not.toHaveBeenCalled()
  })
  it('prefers the dispatch receipt over a later stale or missing-element error', async () => {
    const test = setup()
    await test.controller.execute(call('hidden', 'browser_click'), async () => '{"ok":false,"reason":"hidden","dispatched":false}')
    expect(test.read().operations.at(-1)?.state).toBe('not_completed')
    await test.controller.execute(call('sent', 'browser_type'), async () => '{"ok":false,"reason":"invalid","requiresRefresh":true,"dispatched":true}')
    expect(test.read().operations.at(-1)?.state).toBe('uncertain')
    const replay = vi.fn()
    expect(JSON.parse(await test.controller.execute(call('retry', 'browser_type'), replay)).reason).toBe('verification_required')
    expect(replay).not.toHaveBeenCalled()
  })
  it('站点点击按原生回执区分按下前文档变化和点击后的不确定结果', async () => {
    const test = setup()
    const click = (id: string) => call(id, 'browser_package_act', { action: 'click', selector: '#card' })
    const stale = { ok: false, reason: 'stale', error: '页面文档已变化，请重新读取后操作' }
    await test.controller.execute(click('before'), async () => JSON.stringify({ ...stale, dispatched: false, retry: false }))
    expect(test.read().operations.at(-1)?.state).toBe('not_completed')
    await test.controller.execute(call('fresh', 'browser_package_read', { action: 'query' }), async () => '{"ok":true,"nodes":[]}')
    const after = vi.fn(async () => JSON.stringify({ ...stale, dispatched: true }))
    await test.controller.execute(click('after'), after)
    expect(after).toHaveBeenCalledOnce()
    expect(test.read().operations.at(-1)?.state).toBe('uncertain')
    const retry = vi.fn()
    expect(JSON.parse(await test.controller.execute(click('retry'), retry)).reason).toBe('verification_required')
    expect(retry).not.toHaveBeenCalled()
    test.controller.dispose()
  })
  it('failed read-only eval does not fence subsequent actions, but unknown scripts still do', async () => {
    const test = setup()
    await expect(test.controller.execute(call('read', 'browser_eval', { script: 'document.title' }), async () => { throw new Error('timeout') })).rejects.toThrow('timeout')
    await test.controller.execute(call('read2', 'browser_eval', { script: 'document.querySelector("h1")?.textContent' }), async () => '{"ok":false,"error":"frame lost"}')
    expect(test.read().operations).toEqual([])
    const act = vi.fn(async () => '{"ok":true}')
    await test.controller.execute(call('click', 'browser_click'), act)
    expect(act).toHaveBeenCalledOnce()
    await test.controller.execute(call('write', 'browser_eval', { script: 'document.querySelector("button").click()' }), async () => '{"ok":false,"error":"timeout"}')
    expect(test.read().operations.at(-1)?.state).toBe('uncertain')
    expect(JSON.parse(await test.controller.execute(call('retry', 'browser_click'), act)).reason).toBe('verification_required')
    expect(act).toHaveBeenCalledOnce()
  })
  it('takeover while dispatch is pending records uncertainty and never completes the run', async () => {
    const test = setup(); let release!: (result: string) => void
    const job = test.controller.execute(call('op', 'browser_click'), () => new Promise(resolve => { release = resolve }))
    await Promise.resolve(); await Promise.resolve(); test.abort.abort(); release('{"ok":true}')
    await expect(job).rejects.toThrow(); expect(test.read().status).toBe('interrupted'); expect(test.read().operations[0].state).toBe('uncertain')
  })
  it('budget stops new work and diagnostics never store prompts, credentials or DOM', async () => {
    const test = setup(); test.controller.request(100)
    await test.controller.execute(call('read', 'browser_get_page', { secret: 'synthetic-password' }), async () => '{"snapshot":"synthetic-private-dom"}')
    const dump = JSON.stringify(test.read()); expect(dump).not.toMatch(/synthetic-password|synthetic-private-dom/)
    const run = newRun('limited'); run.usage.requests = DEFAULT_RUN_LIMITS.requests
    expect(() => assertBudget(run)).toThrow('预算')
    expect(classifyFailure(new Error('HTTP 402 balance'))).toBe('credit')
    expect(classifyFailure(new Error('HTTP 401 Unauthorized'))).toBe('credentials')
  })
  it('prefers status and receipt codes over incidental words and numbers in an error', async () => {
    expect(classifyFailure({ httpStatus: 429, error: 'HTTP 401 密钥无效' })).toBe('rate_limit')
    expect(classifyFailure({ status: 503, error: '余额不足' })).toBe('service_error')
    expect(classifyFailure({ reason: 'loading', error: '请等待授权' })).toBe('loading')
    expect(classifyFailure('加载第 401 题失败')).toBe('unknown')
    expect(classifyFailure('打开第 402 页失败')).toBe('unknown')
    expect(classifyFailure('无法获取 #429')).toBe('unknown')
    const test = setup()
    const result = await test.controller.execute(call('read', 'browser_get_page'),
      async () => JSON.stringify({ ok: false, requiresRefresh: true, error: '授权按钮已变化' }))
    expect(JSON.parse(result).recovery.code).toBe('stale_target')
    expect(test.read().trace?.some(step => step.event === 'failure' && step.code === 'stale_target')).toBe(true)
  })
  it('区分服务故障、连接失败、限流和额度问题，不保存服务端正文', () => {
    expect(classifyFailure({ reason: 'invalid', error: '页面没有“网络凭据”这个按钮' })).toBe('unknown')
    expect(classifyFailure({ code: 'invalid_api_key', message: 'error' })).toBe('credentials')
    expect(classifyFailure({ code: 'rate_limit_exceeded', message: 'error' })).toBe('rate_limit')
    expect(classifyFailure({ reason: 'invalid', error: 'button not found: HTTP 503' })).toBe('unknown')
    const cycle: { error?: unknown } = {}
    cycle.error = { error: cycle }
    expect(classifyFailure(cycle)).toBe('unknown')
    for (const text of ['HTTP 503 服务暂不可用', 'HTTP/1.1 502 Bad Gateway', '模型请求失败（HTTP 504）', 'HTTP 500 内部 401']) {
      expect(classifyFailure(new Error(text))).toBe('service_error')
    }
    expect(classifyFailure('HTTP 429 balance')).toBe('rate_limit')
    expect(classifyFailure('HTTP 402 upstream HTTP 503')).toBe('credit')
    expect(classifyFailure('connection reset id=503401')).toBe('network')
    expect(classifyFailure('题号 503')).toBe('unknown')
    expect(classifyFailure('HTTP 503 用户已停止')).toBe('cancelled')
    const test = setup()
    test.controller.fail(new Error('HTTP 503 private-response-id'))
    expect(test.read()).toMatchObject({ status: 'failed', failure: 'service_error' })
    expect(JSON.stringify(test.read())).not.toContain('private-response-id')
  })
})

it('recovered work cannot claim completion or start a stale monitor before observing the page', async () => {
  const previous = newRun('old'); transitionRun(previous, 'running')
  const test = setup(interruptRun(previous)); const execute = vi.fn(async () => '{"ok":true}')
  for (const action of [call('done', 'browser_finish', { status: 'done' }), call('watch', 'browser_watch')]) expect(JSON.parse(await test.controller.execute(action, execute)).ok).toBe(false)
  expect(execute).not.toHaveBeenCalled()
})
it('stops apparent successful clicks that repeatedly leave the same observed page unchanged', async () => {
  const test = setup()
  await test.controller.execute(call('read', 'browser_get_page'), async () => '{"snapshot":"same page"}')
  for (let i = 0; i < 8; i++) await test.controller.execute(call('click-' + i, 'browser_click'), async () => '{"ok":true,"snapshot":"same page"}')
  expect(() => test.controller.request(10)).toThrow('预算')
})
it('cannot bypass recovery with plain final text or a blank page response', async () => {
  const previous = newRun('old'); transitionRun(previous, 'running')
  const test = setup(interruptRun(previous))
  await test.controller.execute(call('empty', 'browser_get_page'), async () => '{"ok":true,"empty":true,"snapshot":""}')
  expect(test.read().needsObservation).toBe(true)
  expect(test.controller.beforeComplete()).toBeTruthy()
  expect(test.controller.beforeComplete()).toBeTruthy()
  expect(() => test.controller.beforeComplete()).toThrow('恢复检查尚未完成')
})

it.each(['browser_select_tab', 'browser_site_school__run'])('连续 %s 错误不能绕过失败限制', async name => {
  const test = setup()
  const dispatch = vi.fn(async () => '{"ok":true,"result":{"ok":false}}')
  for (let i = 0; i < DEFAULT_RUN_LIMITS.consecutiveFailures; i++) {
    await test.controller.execute(call('failure-' + i, name, { browser_id: 'invalid' }), dispatch)
  }
  expect(() => test.controller.request(1)).toThrow('预算')
  expect(test.read().usage.failures).toBe(DEFAULT_RUN_LIMITS.consecutiveFailures)
  if (name === 'browser_select_tab') expect(dispatch).not.toHaveBeenCalled()
})

it('检查点恢复入口有原工具和实际观察时才产生宿主页面证据', async () => {
  const test = setup()
  const execute = (id: string, extra: object) => test.controller.execute(
    call(id, 'browser_workflows', { action:'resume', id:'checkpoint' }),
    async () => JSON.stringify({ ok:true, observed:true, result:{ workflow_tool:'browser_site_example__read' }, ...extra }),
  )
  expect(JSON.parse(await execute('unbound', {})).observation_id).toBeUndefined()
  expect(JSON.parse(await execute('unobserved', { workflow_tool:'browser_site_example__read', observed:false })).observation_id).toBeUndefined()
  expect(JSON.parse(await execute('actual', { workflow_tool:'browser_site_example__read' }))).toMatchObject({
    observation_id:'actual', observed_browser_id:'tab',
  })
  test.controller.dispose()
})

it('恢复时其他标签的较新观察不能抹去原标签已派发但未核对的操作', () => {
  const previous = newRun('old')
  previous.operations = [{ id:'click', tool:'browser_click', browserId:'original', at:1, sequence:1, state:'dispatched' }]
  previous.observation = { id:'read', browserId:'other', at:2, sequence:2 }
  expect(newRun('resume', 3, previous).operations).toMatchObject([{ id:'click', state:'uncertain' }])
})
