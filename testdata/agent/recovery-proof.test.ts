import { describe, expect, it, vi } from 'vitest'
import { createRunController } from '../../src/services/agent/core/controller'
import { newRun } from '../../src/services/agent/core/run'

const url = 'https://example.test/project'
const call = (id: string, name: string, args = {}) => ({ id, name, arguments: JSON.stringify(args) })
const page = { url, snapshot: '草稿尚未保存' }
function setup(prepareBrowser?: () => Promise<string>, readOperationDocument?: () => Promise<{ url: string; started: number } | undefined>) {
  let state = newRun('verification')
  const scope = { url, revision: 4 }
  const checkpoint = vi.fn(async (): Promise<void> => {})
  const controller = createRunController({
    run: state,
    changed: value => { state = value },
    browserId: () => 'original',
    browserReadScope: () => scope,
    prepareBrowser,
    readOperationDocument,
    signal: new AbortController().signal,
    checkpoint,
  })
  controller.state('running')
  const save = vi.fn(async () => '{"ok":true}')
  const loseReply = () => controller.execute(call('lost', 'browser_click'),
    async () => '{"ok":false,"dispatched":true,"error":"network"}')
  const retry = () => controller.execute(call('retry', 'browser_click'), save)
  const read = (id = 'read', data = page) =>
    controller.execute(call(id, 'browser_get_page'), async () => JSON.stringify(data))
  const check = async (id: string, evidence: string, outcome: string) => JSON.parse(await controller.execute(call('verify', 'browser_verify_operation', {
    operation_id: state.operations[0].id,
    observation_id: id,
    outcome,
    evidence,
  }), save))
  const verify = (id = 'read') => check(id, page.snapshot, 'not_completed')
  return { controller, state: () => state, scope, save, checkpoint, read, loseReply, retry, verify, check }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('写入后的证据必须绑定原操作', () => {
  it.each([
    ['已保存，回执 A305', '未保存', 'not_completed'],
    ['已保存，回执 A305', '已保存', 'not_completed'],
    ['- status "Not submitted"', 'submitted', 'completed'],
    ['- status "未保存"', '未保存', 'completed'],
    ['- status "保存失败"', '保存失败', 'completed'],
    ['- status "Saving..."', 'Saving...', 'completed'],
    ['- status "提交中，请稍候"', '提交中', 'not_completed'],
    ['- button "保存" [ref=e1]', '保存', 'not_completed'],
    ['- textbox "备注" [ref=e1] value="已保存"', '已保存', 'completed'],
    ['- row "回执 A3051"', '回执 A305', 'completed'],
    ['- row "回执 A305-2"', 'A305', 'completed'],
    ['- row "回执 A305 | 已提交"', '回执 A305', 'not_completed'],
    ['- status "保存失败，编号 8392"', '编号 8392', 'completed'],
    ['- status "已取消，编号 8392"', '编号 8392', 'completed'],
    ['- status "已取消"', '已取消', 'not_completed'],
    ['- status "not_completed"', 'not_completed', 'completed'],
    ['- button "保存草稿" [ref=e2]', '保存草稿', 'not_completed'],
    ['- not submitted', 'submitted', 'completed'],
    ['- row "草稿 1 | 已保存"\n- row "草稿 2 | 未保存"', '草稿', 'not_completed'],
    ['- row "回执 A305"', '回执 A306', 'completed'],
    ['- row "回执 A305"', '回执 A3051', 'completed'],
    ['- heading "个人空间"', '个人空间', 'completed'],
    ['- heading "个人空间"', '个人空间', 'not_completed'],
    ['- status "连接超时，结果待核实"', '连接超时', 'not_completed'],
    ['- status "Network error: failed to fetch"', 'failed', 'not_completed'],
    ['- row "编号 A305"', '编号 A305', 'not_completed'],
    ['- text "未查到结果"', '未查到结果', 'not_completed'],
    ['- text "如果保存失败，请重试"', '保存失败', 'not_completed'],
    ['- status "请确认是否已提交"', '已提交', 'completed'],
    ['- link "未提交" [ref=e4]', '未提交', 'not_completed'],
    ['- text "草稿箱"\n- status "保存成功"', '草稿箱', 'not_completed'],
  ])('有效编号不能代替页面证据 %s / %s / %s', async (snapshot, evidence, outcome) => {
    const t = setup()
    await t.loseReply()
    await t.read('read', { url, snapshot })
    const result = await t.check('read', evidence, outcome)
    expect(result).toMatchObject({ ok: false, dispatched: false, reason: 'verification_required' })
    await t.retry()
    expect(t.save).not.toHaveBeenCalled()
    expect(t.state().operations[0].state).toBe('uncertain')
    expect(JSON.stringify(t.state())).not.toContain(snapshot)
    t.controller.dispose()
  })

  it.each([
    ['- status "草稿已保存"', '草稿已保存', 'completed'],
    ['- status "草稿尚未保存"', '页面显示「草稿尚未保存」', 'not_completed'],
    ['- status "Not submitted"', 'Not submitted', 'not_completed'],
    ['- status "保存请求已取消"', '保存请求已取消', 'not_completed'],
    ['- status "订单取消成功"', '订单取消成功', 'completed'],
    ['- status "本次提交失败，稍后重试"', '提交失败', 'not_completed'],
    ['- status "Failed to save"', 'Failed to save', 'not_completed'],
    ['- row "草稿 1 | 已保存"\n- row "草稿 2 | 未保存"', '草稿 2 | 未保存', 'not_completed'],
    ['- row "项目 A  |  回执：B0091"', '回执: B0091', 'completed'],
    ['- status "La commande a été enregistrée"', 'La commande a été enregistrée', 'completed'],
  ])('证据引用有误时可以使用原回执纠正 %s', async (snapshot, evidence, outcome) => {
    const t = setup()
    await t.loseReply()
    await t.read('read', { url, snapshot })
    expect((await t.check('read', '没在回执中的内容', outcome)).ok).toBe(false)
    expect((await t.check('read', evidence, outcome)).ok).toBe(true)
    expect(JSON.stringify(t.state())).not.toContain(evidence)
    t.controller.dispose()
  })

  it('适配包只接纳业务数据，不接纳顶层提示或相反的字段', async () => {
    const t = setup()
    await t.loseReply()
    await t.controller.execute(call('read', 'browser_site_example__records'), async () => JSON.stringify({
      ok: true, read_only: true, observed: true, hint: '草稿尚未保存', result: { saved: true },
    }))
    expect((await t.verify()).ok).toBe(false)
    expect((await t.check('read', 'saved: false', 'not_completed')).ok).toBe(false)
    expect((await t.check('read', 'saved: true', 'not_completed')).ok).toBe(false)
    expect((await t.check('read', 'saved: true', 'completed')).ok).toBe(true)
    t.controller.dispose()
  })

  it('截图保留原有的人工可见状态描述路径，不把图片写入运行状态', async () => {
    const t = setup()
    await t.loseReply()
    await t.controller.execute(call('read', 'browser_screenshot'), async () =>
      JSON.stringify({ ok: true, image: 'data:image/png;base64,AAAA' }))
    expect((await t.check('read', '仍然显示个人空间', 'not_completed')).ok).toBe(false)
    expect((await t.check('read', '右上角出现绿色对勾', 'completed')).ok).toBe(true)
    expect(JSON.stringify(t.state())).not.toContain('data:image')
    t.controller.dispose()
  })

  it.each([
    { httpStatus: 403 }, { captcha: true }, { challenge: true }, { protectedSnapshot: true },
    { sensitive: true }, { loginRequired: true }, { requiresRefresh: true }, { tabChanged: true },
    { resultUncertain: true }, { noProgress: true }, { pendingOperations: [{}] }, { url: url + '/other' },
  ])('保留阻塞信息，但 %o 不能作为重试依据', async flags => {
    const t = setup()
    await t.loseReply()
    await t.read('previous')
    const result = JSON.parse(await t.read('read', { ...page, ...flags }))
    expect(result.observation_id).toBeUndefined()
    expect((await t.verify('previous')).ok).toBe(false)
    expect((await t.verify()).ok).toBe(false)
    await t.retry()
    expect(t.save).not.toHaveBeenCalled()
    expect(t.state().operations[0].state).toBe('uncertain')
    await t.read('fresh')
    expect((await t.verify('fresh')).ok).toBe(true)
    await t.retry()
    expect(t.save).toHaveBeenCalledOnce()
    expect(JSON.stringify(t.state())).not.toContain(page.snapshot)
    t.controller.dispose()
  })

  it.each([
    { authentication_only: true }, { document_list_only: true }, { navigation_only: true },
    { result: { noProgress: true } }, { result: { loginRequired: true } }, { result: { challenge: true } },
    { result: { workflowPending: true } }, { result: { status: 'pending' } }, { read_only: false },
  ])('适配包 %o 未证明写入结果，正常只读查询仍能解除阻塞', async flags => {
    const t = setup()
    await t.loseReply()
    const records = (id: string, meta = {}) => t.controller.execute(call(id, 'browser_site_example__records'),
      async () => JSON.stringify({ ok: true, observed: true, read_only: true, result: { rows: [page.snapshot] }, ...meta }))
    expect(JSON.parse(await records('bad', flags)).observation_id).toBeUndefined()
    expect((await t.verify('bad')).ok).toBe(false)
    await t.retry()
    expect(t.save).not.toHaveBeenCalled()
    expect(JSON.parse(await records('good')).observation_id).toBe('good')
    expect((await t.verify('good')).ok).toBe(true)
    t.controller.dispose()
  })

  it.each(['before', 'during', 'takeover', 'navigation'])('乱序或过期读取不允许重试 %s', async mode => {
    const t = setup()
    const receipt = deferred<string>()
    const inFlight = mode === 'during'
      ? t.controller.execute(call('saving', 'browser_click'), () => receipt.promise)
      : undefined
    if (inFlight) await vi.waitFor(() => expect(t.state().operations[0].state).toBe('pending'))
    else if (mode !== 'before') await t.loseReply()
    const delayed = deferred<string>()
    const read = t.controller.execute(call('old', 'browser_get_page'), () => delayed.promise)
    if (mode === 'before') await t.loseReply()
    if (mode === 'takeover') t.scope.revision++
    if (mode === 'navigation') t.scope.url += '/child'
    delayed.resolve(JSON.stringify(page))
    expect(JSON.parse(await read).observation_id).toBeUndefined()
    expect((await t.verify('old')).ok).toBe(false)
    await t.retry()
    expect(t.save).not.toHaveBeenCalled()
    if (inFlight) {
      receipt.resolve('{"ok":false,"dispatched":true}')
      await inFlight
      expect((await t.verify('old')).ok).toBe(false)
    }
    expect(t.state().operations[0].state).toBe('uncertain')
    t.controller.dispose()
  })

  it('普通读页不检查文档，结果未知时无法读取文档就保留待核验状态', async () => {
    const probe = vi.fn(async () => undefined)
    const t = setup(undefined, probe)
    await t.read('ordinary')
    expect(probe).not.toHaveBeenCalled()
    await t.loseReply()
    expect(JSON.parse(await t.read()).observation_id).toBeUndefined()
    expect(probe).toHaveBeenCalledOnce()
    expect((await t.verify()).ok).toBe(false)
    await t.retry()
    expect(t.save).not.toHaveBeenCalled()
    t.controller.dispose()
  })

  it.each(['newer', 'takeover', 'reloaded'])('等待实时文档标识期间发生变化，旧核验不能释放写入锁 %s', async mode => {
    const document = { url, started: 200 }
    const probe = vi.fn(async () => document)
    const t = setup(undefined, probe)
    await t.loseReply()
    await t.read()
    const delayed = deferred<typeof document>()
    probe.mockImplementationOnce(() => delayed.promise)
    const verifying = t.verify()
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2))
    if (mode === 'newer') await t.read('new', { url, snapshot: '草稿已保存' })
    if (mode === 'takeover') t.scope.revision++
    delayed.resolve(mode === 'reloaded' ? { url, started: 201 } : document)
    expect((await verifying).ok).toBe(false)
    await t.retry()
    expect(t.save).not.toHaveBeenCalled()
    expect(t.state().operations[0].state).toBe('uncertain')
    if (mode === 'newer') {
      expect(t.state().observation?.id).toBe('new')
      expect((await t.check('new', '草稿已保存', 'completed')).ok).toBe(true)
    }
    expect(JSON.stringify(t.state())).not.toContain(url)
    t.controller.dispose()
  })

  it('核验结果落盘之前及失败之后都不能释放写入锁', async () => {
    const t = setup()
    await t.loseReply()
    await t.read()
    const writing = deferred<void>()
    t.checkpoint.mockImplementationOnce(async () => {
      await writing.promise
      throw new Error('checkpoint failed')
    })
    const verify = t.verify()
    await t.retry()
    expect(t.save).not.toHaveBeenCalled()
    writing.resolve()
    await expect(verify).rejects.toThrow('checkpoint failed')
    await t.retry()
    expect(t.save).not.toHaveBeenCalled()
    expect((await t.verify()).ok).toBe(false)
    expect(t.state().operations[0].state).toBe('uncertain')
    await t.read('fresh')
    expect((await t.verify('fresh')).ok).toBe(true)
    t.controller.dispose()
  })

  it('准备标签后重新检查另一项并发操作', async () => {
    const both = deferred<string>()
    const t = setup(() => both.promise)
    const first = t.loseReply()
    const second = t.retry()
    both.resolve('original')
    await first
    expect(JSON.parse(await second)).toMatchObject({ ok: false, dispatched: false })
    expect(t.save).not.toHaveBeenCalled()
    t.controller.dispose()
  })

  it('服务报告结果不明时，即使其他字段互相矛盾仍需核验', async () => {
    const t = setup()
    const output = await t.controller.execute(call('save', 'browser_click'),
      async () => '{"ok":true,"dispatched":false,"resultUncertain":true}')
    expect(JSON.parse(output)).toMatchObject({ ok: false, resultUncertain: true })
    await t.retry()
    expect(t.save).not.toHaveBeenCalled()
    expect(t.state().operations[0].state).toBe('uncertain')
    t.controller.dispose()
  })
})
