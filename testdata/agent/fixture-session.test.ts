import { expect, it } from 'vitest'
import { fixtureStatus, openFixture } from '../../scripts/agent-web/cli.mjs'

const url = 'http://127.0.0.1:45001/'
const owner = { id: 'new', title: '127.0.0.1', browserId: 'tab', busy: false }
const created = { id: owner.browserId, sessionId: owner.id, url }

it.each(['transient', 'again', 'deadline', 'denied'])('只读状态查询限制在原回合内，绝不重发用户任务 %s', async mode => {
  const calls: string[] = []
  const task = { id: owner.id, messageId: 'existing' }
  const report: { statusRetries?: number } = {}
  const call = async (name: string, args: typeof task) => {
    expect(args).toBe(task)
    calls.push(name)
    if (mode === 'transient' && calls.length === 2) return owner
    throw Object.assign(new Error('status'), { timeout: mode !== 'denied' })
  }
  const result = fixtureStatus(call, task, report, Date.now() + (mode === 'deadline' ? 10_000 : 70_000))
  if (mode === 'transient') await expect(result).resolves.toBe(owner)
  else await expect(result).rejects.toThrow('status')
  const retry = mode === 'transient' || mode === 'again'
  expect(report.statusRetries).toBe(retry ? 1 : undefined)
  expect(calls).toEqual(retry ? ['agent.status', 'agent.status'] : ['agent.status'])
})

function open(mode: string, calls: string[], waitForPage = async () => mode !== 'unseen') {
  const call = async (method: string) => {
    calls.push(method)
    const tab = { url, id: 'tab', createdAt: mode === 'old' ? 1 : Date.now(), title: '演示工作台' }
    switch (method) {
      case 'browser.open':
        if (mode === 'normal') return created
        throw Object.assign(new Error('open'), { timeout: mode !== 'denied' })
      case 'browser.list': return mode === 'duplicates' ? [tab, tab] : [{ ...tab, url: mode === 'redirect' ? url + 'other' : url }]
      case 'agent.list': return mode === 'owners' ? [owner, owner] : [{ ...owner, busy: mode === 'busy' }]
      case 'agent.status': return { ...owner, status: 'idle', browserId: mode === 'switched' ? 'elsewhere' : 'tab',
        messages: mode === 'used' ? [{ role: 'user' }] : [] }
      default: throw Error('unexpected method')
    }
  }
  return openFixture(call, mode === 'public' ? 'https://example.org/' : url, mode === 'existing' ? [owner] : [], waitForPage)
}

it('打开正常时没有额外调用，丢失回执时只核对新建的本机空会话', async () => {
  const normal: string[] = [], timeout: string[] = []
  await expect(open('normal', normal)).resolves.toEqual(created)
  expect(normal).toEqual(['browser.open'])
  await expect(open('timeout', timeout)).resolves.toEqual({ ...created, recoveredOpen: true })
  expect(timeout).toEqual(['browser.open', 'browser.list', 'agent.list', 'agent.status'])
})

it('超时后先等原始页面，未观察到加载前不接管，不重新打开', async () => {
  const calls: string[] = []
  let finish!: (loaded: boolean) => void
  const loaded = new Promise<boolean>(resolve => { finish = resolve })
  const result = open('timeout', calls, () => loaded)
  await Promise.resolve()
  expect(calls).toEqual(['browser.open'])
  finish(true)
  await expect(result).resolves.toEqual({ ...created, recoveredOpen: true })
  expect(calls).toEqual(['browser.open', 'browser.list', 'agent.list', 'agent.status'])
})

it.each(['denied', 'public', 'unseen', 'old', 'duplicates', 'redirect', 'owners', 'existing', 'busy', 'switched', 'used'])(
  '不接管未确认的测试页面，也不重发打开或删除请求 %s', async mode => {
    const calls: string[] = []
    await expect(open(mode, calls)).rejects.toThrow('open')
    expect(calls.filter(method => method === 'browser.open')).toHaveLength(1)
    expect(calls).not.toContain('agent.remove')
    if (['denied', 'public', 'unseen'].includes(mode)) expect(calls).toEqual(['browser.open'])
  },
)
