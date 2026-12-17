import { describe, expect, it, vi } from 'vitest'
import { createWebsiteCheckpointStore, sameWorkflowInput, type WebsiteCheckpoint } from '../../src/services/agent/websiteRuntime/checkpoints'
import { runtimeBinding } from './fixtures/websiteRuntime'
const entry = (id = 'one', sessionId = 'chat'): WebsiteCheckpoint => ({ id, sessionId, browserId: 'tab', name: 'browser_site_academy__read_catalog',
  installed: { ...runtimeBinding(), source: 'repository-source' }, input: { course: 'example' }, state: { phase: 'waiting' }, updatedAt: 1000 })
describe('持久网站流程检查点', () => {
  it('跨实例重新读取原版本和状态，并隔离会话及网站的清理范围', async () => {
    let document: any = null
    const io = { read: async () => structuredClone(document), write: async (value: any) => { document = structuredClone(value) } }
    let store = createWebsiteCheckpointStore(io)
    await Promise.all([store.save(entry()), store.save(entry('two', 'other-chat'))])
    store = createWebsiteCheckpointStore(io)
    expect(await store.list('chat')).toEqual([entry()])
    expect(await store.sessionIds()).toEqual(new Set(['chat', 'other-chat']))
    await store.removeSession('chat')
    expect(await store.sessionIds()).toEqual(new Set(['other-chat']))
    expect(await store.list('other-chat')).toEqual([entry('two', 'other-chat')])
    await store.removeHost('academy.example')
    expect(document.entries).toEqual([])
    expect(await store.sessionIds()).toEqual(new Set())
    expect(sameWorkflowInput({ a: 1, b: { x: 2 } }, { b: { x: 2 }, a: 1 })).toBe(true)
  })
  it('自动提交只跟随同一流程及版本，运行包状态无法扩大授权', async () => {
    let document: any = null
    const io = { read: async () => structuredClone(document), write: async (value: any) => { document = structuredClone(value) } }
    const store = createWebsiteCheckpointStore(io)
    const grant = { labels: ['提交'], accountUpdatedAt: 4 }
    const revision = entry().installed.revision
    await store.save({ ...entry(), submissions: grant })
    expect((await store.list('chat'))[0].submissions).toBeUndefined()
    await expect(store.setSubmissions('another', 'one', 'tab', revision, grant)).rejects.toThrow('不匹配')
    await expect(store.setSubmissions('chat', 'one', 'tab', 'another', grant)).rejects.toThrow('不匹配')
    await store.setSubmissions('chat', 'one', 'tab', revision, grant)
    await store.save({ ...entry(), state: { phase: 'next' }, submissions: { ...grant, labels: ['other'] } })
    expect((await createWebsiteCheckpointStore(io).list('chat'))[0].submissions).toEqual(grant)
    await store.setSubmissions('chat', 'one', 'tab', revision, null)
    expect((await store.list('chat'))[0].submissions).toBeUndefined()
    await store.setSubmissions('chat', 'one', 'tab', revision, grant)
    await store.save({ ...entry(), input: { course: 'different' } })
    expect((await store.list('chat'))[0].submissions).toBeUndefined()
  })
  it('显式升级仅保留同源兼容工具的进度，防止陈旧更新和跨版本自动提交', async () => {
    let document: any = null
    const store = createWebsiteCheckpointStore({read: async () => structuredClone(document),
      write: async value => { document = structuredClone(value) }})
    const old = { ...entry(), input: {} }
    await store.save(old)
    await store.setSubmissions('chat', 'one', 'tab', old.installed.revision, {labels:['提交'],accountUpdatedAt:1})
    const [saved] = await store.list('chat')
    const installed = {...old.installed,revision:'b'.repeat(40)}
    const check = vi.fn()
    for (const change of [{source:'different'}, {host:'other.example'}, {siteId:'other'},
      {tool:{...installed.tool,commands:['document.click'] as const}},
      {tool:{...installed.tool,parameters:{type:'object',properties:{title:{type:'string'}},required:['title']}}}]) {
      await expect(store.upgrade(saved, {...installed,...change} as typeof installed, check)).rejects.toThrow()
    }
    await expect(store.upgrade(old, installed, check)).rejects.toThrow('已变化')
    expect(check).not.toHaveBeenCalled()
    await expect(store.upgrade(saved, installed, () => { throw new Error('busy') })).rejects.toThrow('busy')
    expect((await store.list('chat'))[0]).toEqual(saved)
    await store.upgrade(saved, installed, check)
    const [updated] = await store.list('chat')
    expect(updated.state).toEqual(saved.state)
    expect(updated.input).toEqual(saved.input)
    expect(updated.installed.revision).toBe(installed.revision)
    expect(updated.submissions).toBeUndefined()
    expect(check).toHaveBeenCalledOnce()
    await expect(store.upgrade(saved, installed, check)).rejects.toThrow('已变化')
  })
  it('只为指定升级开启新增可选布尔参数，拒绝覆盖、重复和未声明选项', async () => {
    let document: any = null
    const store = createWebsiteCheckpointStore({ read: async () => structuredClone(document),
      write: async value => { document = structuredClone(value) } })
    const old = { ...entry(), input: { existing: false } }
    const existing = { type: 'boolean' }
    old.installed = { ...old.installed, tool: { ...old.installed.tool, parameters: { type: 'object', properties: { existing, prior: existing } } } }
    await store.save(old)
    const [saved] = await store.list('chat')
    const installed = { ...old.installed, revision: 'b'.repeat(40), tool: { ...old.installed.tool,
      parameters: { type: 'object', properties: { existing, prior: existing, skip: existing, note: { type: 'string' } } } } }
    for (const options of [['existing'], ['prior'], ['note'], ['unknown'], ['skip', 'skip'], ['__proto__']]) {
      await expect(store.upgrade(saved, installed, vi.fn(), options)).rejects.toThrow('可选布尔参数')
    }
    expect((await store.list('chat'))[0]).toEqual(saved)
    await store.upgrade(saved, installed, vi.fn(), ['skip'])
    expect((await store.list('chat'))[0].input).toEqual({ existing: false, skip: true })
  })
  it('拒绝超限状态或损坏数据，写入失败不会覆盖已保存检查点', async () => {
    let document: any = { version: 1, entries: [entry()] }
    const write = vi.fn(async (value: any) => { document = structuredClone(value) })
    const store = createWebsiteCheckpointStore({ read: async () => structuredClone(document), write })
    await expect(store.save({ ...entry(), state: { text: 'x'.repeat(8193) } })).rejects.toThrow('超过限制')
    expect(write).not.toHaveBeenCalled()
    write.mockRejectedValueOnce(new Error('disk unavailable'))
    await expect(store.save(entry('two'))).rejects.toThrow('disk unavailable')
    expect(await store.list('chat')).toEqual([entry()])
    document = { version: 1, entries: [{ ...entry(), state: null }] }
    await expect(store.list('chat')).rejects.toThrow('无效')
    expect(write).toHaveBeenCalledTimes(1)
  })
})
