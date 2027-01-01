// node scripts/test-agent-web.mjs --live --cases G01,G05 --slow --cards --cli <zerror-cli>
// 需要运行中的开发版。会使用当前模型和额度。只在本机临时站点测试，不覆盖已有会话和模型设置。
import { fixtureStatus, openFixture, websiteTestCli } from './agent-web/cli.mjs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { describeApproval, describeTurn } from './agent-web/diagnostics.mjs'
import { acceptanceCases, cases, pairedCases, recoveryCases } from './agent-web/cases.mjs'
import { recoveryAcceptance, webAcceptance } from './agent-web/acceptance.mjs'
import { checkGoalLink } from './agent-web/recovery-scenarios.mjs'

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, slow: { type: 'boolean' }, cards: { type: 'boolean' }, 'drop-before-headers': { type: 'boolean' },
  draft: { type: 'boolean' }, cases: { type: 'string' }, cli: { type: 'string' },
} })
const acceptance = values.cases === 'acceptance'
if (acceptance) {
  if (values.cards || values['drop-before-headers']) {
    console.error('标准验收固定使用原始数据和响应头后断网。变体可单独选择 all 或 recovery。')
    process.exit(2)
  }
  values.slow = true
  values.draft = true
}
const selected = acceptance ? [...acceptanceCases.keys()] : values.cases === 'all' ? [...cases.keys()]
  : values.cases === 'paired' ? [...pairedCases]
  : values.cases === 'recovery' ? [...recoveryCases.keys()] : values.cases?.split(',') || []
if (!values.live || !selected.length || selected.some(id => !acceptanceCases.has(id))) {
  console.error('使用 --live --cases acceptance 整批验收，all 运行常规网页，paired 运行配对场景，recovery 验证任务恢复。可单独选择编号。测试消耗当前 Agent 模型的额度。')
  process.exit(2)
}
const call = websiteTestCli(values.cli)
const page = body => `<!doctype html><html lang="zh"><meta charset="utf-8"><title>演示工作台</title>
  <style>body{max-width:960px;margin:32px auto;font:20px/1.6 system-ui}
    td,th,article{padding:10px 20px;text-align:left}button,input{font:inherit}
    article{display:flex;gap:20px;border-bottom:1px solid #ccc}iframe{width:100%;height:310px}
  </style><body>${body}</body></html>`
async function exercise(group) {
  const scenarioRun = acceptanceCases.get(group)(group, values)
  const report = { group, cards: !!values.cards, slow: !!values.slow, turns: [], events: scenarioRun.events }
  if (group === 'G14') report.draft = !!values.draft
  const sessions = await call('agent.list')
  if (sessions.some(s => s.busy)) throw Error('当前有对话正在运行，未启动测试')
  let id, task, openingAt, loaded = false
  const owned = new Set()
  const saves = new Set()
  const server = createServer(async (req, res) => {
    if (req.headers.host !== '127.0.0.1:' + server.address()?.port) return res.writeHead(403).end()
    const path = req.url.split('?')[0]
    if (path === '/' && openingAt && report.firstRequestMs == null) report.firstRequestMs = Date.now() - openingAt
    const r = scenarioRun.respond(path, req.method)
    if (r.drop) {
      // One JS fetch may be replayed by the transport if a connection is
      // closed before headers. Count every arrival, even for the same click.
      saves.add(req.headers['x-operation'])
      report.saveClicks = saves.size
      report.saveRequests = (report.saveRequests || 0) + 1
      report.dropBeforeHeaders = !!values['drop-before-headers']
      if (!report.dropBeforeHeaders) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 13 })
        res.write('{"')
        await delay(120)
      }
      return res.destroy()
    }
    if (r.ms) await delay(r.ms)
    if (res.destroyed) return
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'text/html;charset=utf-8')
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'")
    const fragment = ['/results', '/earlier', '/current'].includes(path)
    res.writeHead(r.status).end(r.body && !fragment ? page(r.body) : r.body)
    if (path === '/') loaded = true
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = `http://127.0.0.1:${server.address().port}/`
    const waitForPage = async () => {
      for (let i = 0; i < 60 && !loaded; i++) await delay(200)
      if (!loaded) return false
      await delay(400)
      return true
    }
    openingAt = Date.now()
    const created = await openFixture(call, url, sessions, waitForPage)
    report.openMs = Date.now() - openingAt
    if (created.recoveredOpen) report.recoveredOpen = true
    if (created.url !== url || !created.sessionId || sessions.some(s => s.id === created.sessionId)) throw Error('未创建独立测试会话')
    id = created.sessionId
    if (!created.recoveredOpen && !await waitForPage()) throw Error('演示页未打开')
    let previousRun
    for (const [index, turn] of scenarioRun.turns.entries()) {
      const started = Date.now()
      const job = await call('agent.run', { sessionId: id, text: turn.text, includePage: turn.includePage })
      if (!job.accepted || job.id !== id || !job.messageId) throw Error('任务未启动')
      task = { id, messageId: job.messageId }
      owned.add(job.messageId)
      const seen = new Set()
      let state, requestedStop = false
      do {
        await delay(turn.outcome === 'stopped' ? 100 : 650)
        state = await fixtureStatus(call, task, report, started + 100_000)
        const current = state.messages?.[0]
        if (state.id !== id || current?.id !== job.messageId) throw Error('测试消息已切换')
        for (const step of current.steps || []) seen.add(step.name)
        const waiting = state.awaitingApproval ? 'approval' : state.awaitingLogin ? 'login' : state.awaitingVerification ? 'verification' : undefined
        if (waiting || Date.now() - started > 100_000) {
          const { steps, ...details } = describeTurn(current)
          report.lastSteps = steps
          report.partial = { status: state.status, ...describeApproval(state), ...details }
          report.waiting = waiting
          throw Error(waiting ? '测试遇到人工确认，停止' : '超过单轮时限')
        }
        if (turn.outcome === 'stopped' && state.busy && current.run?.usage?.requests && !requestedStop) {
          await call('agent.stop', task)
          requestedStop = true
        }
      } while (state.busy)
      task = undefined
      const message = state.messages[0]
      const run = message.run
      const linked = turn.resume === undefined ? undefined : checkGoalLink(previousRun, run, turn.resume)
      const ok = scenarioRun.passes(index, message.content, state.status, seen)
        && (turn.outcome !== 'stopped' || requestedStop) && linked !== false
      const matchedRows = scenarioRun.matchedRows?.(message.content)
      report.turns.push({ ok, linked, matchedRows, status: state.status, runMs: run?.updatedAt - run?.startedAt, ...describeTurn(message) })
      previousRun = run
      if (!ok) break
    }
  } catch (error) {
    if (openingAt && report.openMs == null) report.openMs = Date.now() - openingAt
    report.error = error.message
    if (error?.timeout) report.cliTimeout = true
  }
  finally {
    const stopped = task && await call('agent.stop', task).then(() => true, () => false)
    if (id) {
      // The CLI returns the latest six messages. Our fixtures have at most two turns.
      const cleanupDeadline = Date.now() + 55_000
      for (let i = 0; i < 8; i++) {
        const s = await fixtureStatus(call, { id }, report, cleanupDeadline).catch(() => null)
        if (!s || s.id !== id || s.messages.length > 4 || s.messages.some(m =>
          m.role === 'user' ? !scenarioRun.turns.some(t => t.text === m.content) : !owned.has(m.id))) break
        if (!s.busy) {
          report.cleaned = (await call('agent.remove', { id, confirm: true }).catch(() => null))?.removed === id
          break
        }
        if (!i && task && !stopped && s.messages.some(m => m.role === 'assistant' && m.id === task.messageId)) {
          await call('agent.stop', task).catch(() => {})
        }
        if (Date.now() >= cleanupDeadline) break
        await delay(300)
      }
    }
    server.close()
    server.closeAllConnections()
  }
  report.ok = !report.error && report.cleaned === true && report.turns.length === scenarioRun.turns.length &&
    report.turns.every(r => r.ok) && !report.events.includes('/wrong')
  return report
}
const reports = []
for (const group of selected) {
  const report = await exercise(group)
  if (acceptance || values.cases === 'recovery') reports.push(report)
  console.log(JSON.stringify(report))
  if (!report.ok) process.exitCode = 1
  if (report.error || !report.cleaned || report.turns.some(t => t.status === 'failed')) break
}
if (acceptance) {
  const { ok, failures, overall, measured, limits, extraReads, recoveryOverBudget, recoveredOpens } = webAcceptance(reports)
  // Stdout remains a replayable JSONL file even for an interrupted suite.
  console.error(JSON.stringify({ ok, failures, overall, measured, limits, extraReads, recoveryOverBudget, recoveredOpens }))
  if (!ok) process.exitCode = 1
} else if (values.cases === 'recovery') {
  const { ok, verified, overBudget } = recoveryAcceptance(reports, { slow: !!values.slow, cards: !!values.cards })
  console.error(JSON.stringify({ ok, verified, recoveryOverBudget: overBudget }))
  if (!ok) process.exitCode = 1
}
