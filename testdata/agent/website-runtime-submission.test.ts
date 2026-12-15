import { beforeEach, describe, expect, it, vi } from 'vitest'

const { approval, protocol } = vi.hoisted(() => ({ approval: vi.fn(), protocol: vi.fn() }))
vi.mock('../../src/services/agent/agentApproval', () => ({ requestAgentApproval: approval }))
vi.mock('../../src/services/agent/agentPolicy', () => ({ getAgentPolicy: () => ({ permissionMode: 'explore', submit: 'ask' }) }))
vi.mock('../../src/services/agent/siteAccounts', () => ({ siteAccountOf: () => undefined }))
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

  it('批量填写遇到提交控件即停止，并报告已填写的数量', async () => {
    expect(await run({ host, document, action: 'edit', edits: [
      { action: 'click', selector: '.answer' },
      { action: 'fill', selector: '.input', text: '回答' },
      { action: 'click', selector: '.submit' },
    ] })).toMatchObject({ ok: false, applied: 2, reason: 'partial_edit' })
    expect(approval).not.toHaveBeenCalled()
    expect(protocol.mock.calls.filter(([, , args]) => args.action === 'click').map(([, , args]) => args.selector)).toEqual(['.answer'])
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
