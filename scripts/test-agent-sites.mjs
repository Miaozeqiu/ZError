// Explicit opt-in. These are real sites, unlike test-agent-web.mjs.
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { websiteTestCli } from './agent-web/cli.mjs'
import { describeTurn } from './agent-web/diagnostics.mjs'
import { allowedStep, checks, compareStoredAnswer, pageStatus, siteEvidence } from './agent-web/site-checks.mjs'

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, agent: { type: 'boolean' }, cases: { type: 'string' }, cli: { type: 'string' },
} })
const selected = values.cases?.split(',') || []
if (!values.live || !selected.length || selected.some(key => !Object.hasOwn(checks, key))) {
  console.error('用 --live --cases student,discover,portal 在真实网站核对已安装包。加 --agent 独立请求模型并消耗额度。')
  process.exit(2)
}
const call = websiteTestCli(values.cli)

async function landing(key, id) {
  let previous = ''
  for (let i = 0; i < 25; i++) {
    await delay(500)
    const page = await call('browser.state', { id })
    if (!page.loading && page.url && page.url !== 'about:blank') {
      if (page.url === previous) return pageStatus(key, page.url)
      previous = page.url
    } else previous = ''
  }
  return 'loading'
}

// Clean up only this run's new, idle session with exactly the expected messages.
async function cleanup(id, messageId, goal) {
  for (let i = 0; i < 10; i++) {
    const s = await call('agent.status', { id })
    if (s.id !== id || s.messages.length > (goal ? 2 : 1)
      || s.messages.some(m => m.role === 'user' ? !goal || m.content !== goal : m.role !== 'assistant' || m.id !== messageId)) return false
    if (!s.busy) return (await call('agent.remove', { id, confirm: true })).removed === id
    await delay(400)
  }
  return false
}

async function exercise(key, report, baseline) {
  const { url, tool, args, goal } = checks[key]
  const sessions = await call('agent.list')
  if (sessions.some(s => s.busy)) return { status: 'busy' }
  const tab = await call('browser.open', { url })
  const id = tab.sessionId
  if (tab.url !== url || !tab.id || !id || sessions.some(s => s.id === id)) return { status: 'unexpected_session' }
  let messageId, active
  try {
    const status = await landing(key, tab.id)
    if (status !== 'ready') return { status }
    const initial = await call('agent.status', { id })
    if (initial.id !== id || initial.busy || initial.browserId !== tab.id || initial.messages.length) return { status: 'unexpected_session' }
    const start = Date.now()
    const job = baseline ? await call('agent.run', { sessionId: id, text: goal })
      : await call('tools.run', { sessionId: id, name: tool, args })
    if (!job.accepted || job.id !== id || !job.messageId) return { status: 'not_started' }
    messageId = job.messageId
    active = { id, messageId }
    while (Date.now() - start < 70_000) {
      await delay(450)
      const state = await call('agent.status', active)
      const message = state.messages[0]
      if (state.id !== id || message?.id !== messageId || state.browserId !== tab.id) return { status: 'unexpected_session' }
      if (state.awaitingLogin) return { status: 'login_required' }
      if (state.awaitingVerification || state.awaitingApproval) return { status: 'waiting' }
      if (baseline && message.steps?.some(s => !allowedStep(key, s.name))) return { status: 'unexpected_step' }
      if (state.busy) continue
      active = undefined
      if (baseline) {
        const run = message.run
        report.usage = describeTurn(message).usage
        if (run?.updatedAt >= run?.startedAt) report.runMs = run.updatedAt - run.startedAt
        return await compareStoredAnswer(key, baseline, message, state.status, id, call)
      }
      const out = await call('tools.result', { id, messageId })
      report.directMs = Date.now() - start
      if (out.id !== id || out.messageId !== messageId || out.status !== 'done') return { status: 'tool_failed' }
      return siteEvidence(key, out.result)
    }
    return { status: 'timeout' }
  } finally {
    if (active) await call('agent.stop', active).catch(() => {})
    report.cleaned = await cleanup(id, messageId, baseline && goal).catch(() => false)
  }
}

for (const key of selected) {
  const report = { key, agent: Boolean(values.agent), status: 'not_registered' }
  try {
    const { url, tool } = checks[key]
    const tools = await call('tools.list', { url })
    if (tools.some(t => t.function.name === tool)) {
      const base = await exercise(key, report)
      report.status = base.status
      if (base.status === 'observed' && report.cleaned) {
        report.entries = base.expected.length
        if (values.agent) {
          report.preflightCleaned = report.cleaned
          delete report.cleaned
          Object.assign(report, await exercise(key, report, base))
        }
      }
    }
  } catch {
    report.status = 'probe_failed'
  }
  report.ok = report.cleaned === true && report.status === (values.agent ? 'completed' : 'observed')
  console.log(JSON.stringify(report))
  if (!report.ok) process.exitCode = 1
  if (!report.cleaned || ['waiting', 'timeout', 'unexpected_step', 'unexpected_session', 'probe_failed'].includes(report.status)) break
}
