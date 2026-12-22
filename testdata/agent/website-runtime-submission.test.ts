import { beforeEach, describe, expect, it, vi } from 'vitest'

const { approval, protocol } = vi.hoisted(() => ({ approval: vi.fn(), protocol: vi.fn() }))
vi.mock('../../src/services/agent/agentApproval', () => ({ requestAgentApproval: approval }))
vi.mock('../../src/services/agent/agentPolicy', () => ({ getAgentPolicy: () => ({ permissionMode: 'explore', submit: 'ask' }) }))
vi.mock('../../src/services/agent/siteAccounts', () => ({ siteAccountOf: () => undefined, siteAccountsState: { ready: true }, siteAccountsReady: Promise.resolve() }))
vi.mock('../../src/services/browser/protocol', () => ({ callProtocol: protocol }))
vi.mock('../../src/services/browser/abstractions', () => ({ isHomeworkDoUrl: () => false }))

import { executeWebsiteHostTool } from '../../src/services/agent/websiteRuntime/hostTools'
import { registerPackageWait } from '../../src/services/agent/websiteRuntime/submissionWait'
import type { ChatToolContext } from '../../src/services/agent/toolContext'

const document = { frameId: 'root', loaderId: 'one', url: 'https://school.example/lesson' }
const host = 'school.example'
const name = 'browser_package_act'
const submit = { host, document, action: 'click', effect: 'submit', selector: '.submit' }
let current = document

const run = (args: Record<string, unknown>) => {
  const ctx = { abort: new AbortController().signal, sessionId: 'chat', browserId: () => 'tab', browserEpoch: 7 } as ChatToolContext
  return executeWebsiteHostTool(name, args, ctx, 'tab').then(JSON.parse)
}

describe('网站运行包的填写和提交', () => {
  beforeEach(() => {
    current = document
    approval.mockReset()
    protocol.mockReset()
    protocol.mockImplementation(async (_tab, _method, args) => {
      if (args.action === 'list') return { ok: true, documents: [current] }
      if (args.action === 'query') {
        const option = args.selector === '.answer'
        return { ok: true, nodes: [{ text: option ? 'A' : '提交', tag: 'button', selector: args.selector, index: 1, visible: true }] }
      }
      return args.action === 'fill' ? { ok: true, filled: true } : { ok: true }
    })
  })

  it.each([
    ['建课', '确认建课？'],
    ['加入 课程', '确认加入课程？'],
    ['提交', '确认本次网页操作？'],
  ])('网站提交确认卡依据页面控件「%s」显示操作，拒绝后不点击', async (text, title) => {
    protocol.mockResolvedValueOnce({ ok: true, nodes: [{ text, tag: 'button', selector: '.submit', index: 1, visible: true }] })
    approval.mockResolvedValueOnce(false)
    expect(await run(submit)).toMatchObject({ denied: true, dispatched: false })
    expect(approval).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'submit', websiteSubmission: true, title, detail: expect.stringContaining(text),
    }))
    expect(protocol.mock.calls.some(([, , args]) => args.action === 'click')).toBe(false)
  })

  it('点击前页面文档已替换时只返回未派发，不点击旧控件', async () => {
    protocol.mockRejectedValueOnce(new Error('页面文档已更换，请重新读取后操作'))
    expect(await run({ host, document, action: 'click', selector: '.student-tab' }))
      .toMatchObject({ ok: false, reason: 'not_found', dispatched: false })
    expect(protocol.mock.calls.map(([, , args]) => args.action)).toEqual(['query'])
  })

  it('批量填写遇到提交控件即停止，并报告已填写的数量', async () => {
    expect(await run({ host, document, action: 'edit', edits: [
      { action: 'click', selector: '.answer' },
      { action: 'fill', selector: '.input', text: '回答' },
      { action: 'click', selector: '.submit' },
    ] })).toMatchObject({ ok: false, applied: 2, reason: 'partial_edit' })
    expect(approval).not.toHaveBeenCalled()
    expect(protocol.mock.calls.filter(([, , args]) => args.action === 'click').map(([, , args]) => args.selector)).toEqual(['.answer'])
  })

  it('流程授权只匹配同一会话、账号、页面和指定的提交按钮', async () => {
    const submissions = { sessionId: 'chat', host, labels: ['提交'], accountUpdatedAt: null as number | null }
    const release = registerPackageWait('tab', { signal: new AbortController().signal, pause: vi.fn(), resume: vi.fn(), submissions })
    try {
      expect(await run(submit)).toMatchObject({ ok: true })
      expect(approval).not.toHaveBeenCalled()
      submissions.accountUpdatedAt = 3
      expect(await run(submit)).toMatchObject({ denied: true })
      submissions.accountUpdatedAt = null
      current = { ...document, loaderId: 'reloaded' }
      expect(await run(submit)).toMatchObject({ denied: true })
      current = document
      approval.mockResolvedValue(false)
      expect(await run({ ...submit, effect: 'accept_terms' })).toMatchObject({ reason: 'agreement_declined' })
      submissions.sessionId = 'different'
      expect(await run(submit)).toMatchObject({ denied: true })
      submissions.sessionId = 'chat'
      submissions.labels = ['发布']
      expect(await run(submit)).toMatchObject({ denied: true })
      expect(approval).toHaveBeenCalledTimes(3)
      expect(protocol.mock.calls.filter(([, , args]) => args.action === 'click')).toHaveLength(1)
    } finally { release() }
  })
  it('先暂停等待确认，只对身份仍匹配的页面提交', async () => {
    const pause = vi.fn(), resume = vi.fn()
    const release = registerPackageWait('tab', { signal: new AbortController().signal, pause, resume })
    try {
      approval.mockImplementationOnce(async () => {
        expect(pause).toHaveBeenCalledTimes(1)
        current = { ...document, loaderId: 'new' }
        return true
      })
      expect(await run(submit)).toMatchObject({ ok: false, denied: true, dispatched: false })
      expect(protocol.mock.calls.some(([, , args]) => args.action === 'click')).toBe(false)
      expect(resume).toHaveBeenCalledTimes(1)

      current = document
      approval.mockResolvedValueOnce(true)
      expect(await run(submit)).toMatchObject({ ok: true })
      expect(protocol).toHaveBeenLastCalledWith('tab', 'website_document', submit, { expectedEpoch: 7 })
    } finally { release() }
  })
})
