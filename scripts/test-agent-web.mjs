// node scripts/test-agent-web.mjs --live --cases G01,G05 --slow --cards --cli <zerror-cli>
// 需要运行中的开发版。会使用当前模型和额度。只在本机临时站点测试，不覆盖已有会话和模型设置。
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { describeApproval, describeTurn } from './agent-web/diagnostics.mjs'
import { groups, scenario } from './agent-web/scenarios.mjs'
import { groups as observationGroups, scenario as observationScenario } from './agent-web/observation-scenarios.mjs'

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, slow: { type: 'boolean' }, cards: { type: 'boolean' }, 'drop-before-headers': { type: 'boolean' },
  draft: { type: 'boolean' }, cases: { type: 'string' }, cli: { type: 'string' },
} })
const selected = values.cases?.split(',') || []
if (!values.live || !selected.length || selected.some(id => !groups.includes(id) && !observationGroups.includes(id))) {
  console.error('请用 --live --cases G01,U05 指定场景。支持 G01 到 G16、U01 到 U10，可加 --cards 或 --slow。测试消耗当前 Agent 模型的额度。')
  process.exit(2)
}
const cli = resolve(values.cli || 'src-tauri/target/debug/zerror-cli' + (process.platform === 'win32' ? '.exe' : ''))
function call(method, input = {}) {
  return new Promise((ok, fail) => {
    const child = execFile(cli, ['--no-start', 'call', method, '--json', '-'],
      { windowsHide: true, timeout: 25_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
        try {
          const row = JSON.parse(stdout)
          if (!err && row.ok) return ok(row.result)
        } catch { /* Keep command output and user data out of the report. */ }
        fail(new Error('CLI 请求失败 ' + method))
      })
    child.stdin.on('error', () => fail(new Error('CLI 连接中断')))
    child.stdin.end(JSON.stringify(input))
  })
}
const page = body => `<!doctype html><html lang="zh"><meta charset="utf-8"><title>演示工作台</title>
  <style>body{max-width:960px;margin:32px auto;font:20px/1.6 system-ui}
    td,th,article{padding:10px 20px;text-align:left}button,input{font:inherit}
    article{display:flex;gap:20px;border-bottom:1px solid #ccc}iframe{width:100%;height:310px}
  </style><body>${body}</body></html>`
async function exercise(group) {
  const scenarioRun = observationGroups.includes(group) ? observationScenario(group, values) : scenario(group, values)
  const report = { group, cards: !!values.cards, slow: !!values.slow, turns: [], events: scenarioRun.events }
  if (group === 'G14') report.draft = !!values.draft
  const sessions = await call('agent.list')
  if (sessions.some(s => s.busy)) throw Error('当前有对话正在运行，未启动测试')
  let id, task, loaded = false
  const owned = new Set()
  const saves = new Set()
  const server = createServer(async (req, res) => {
    if (req.headers.host !== '127.0.0.1:' + server.address()?.port) return res.writeHead(403).end()
    const path = req.url.split('?')[0]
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
    const created = await call('browser.open', { url })
    if (created.url !== url || !created.sessionId || sessions.some(s => s.id === created.sessionId)) throw Error('未创建独立测试会话')
    id = created.sessionId
    for (let i = 0; i < 60 && !loaded; i++) await delay(200)
    if (!loaded) throw Error('演示页未打开')
    await delay(400)
    for (const [index, turn] of scenarioRun.turns.entries()) {
      const started = Date.now()
      const job = await call('agent.run', { sessionId: id, text: turn.text })
      if (!job.accepted || job.id !== id || !job.messageId) throw Error('任务未启动')
      task = { id, messageId: job.messageId }
      owned.add(job.messageId)
      const seen = new Set()
      let state, requestedStop = false
      do {
        await delay(turn.outcome === 'stopped' ? 100 : 650)
        state = await call('agent.status', task)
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
      const ok = scenarioRun.passes(index, message.content, state.status, seen)
        && (turn.outcome !== 'stopped' || requestedStop)
      report.turns.push({ ok, status: state.status, runMs: run?.updatedAt - run?.startedAt, ...describeTurn(message) })
      if (!ok) break
    }
  } catch (error) { report.error = error.message }
  finally {
    if (task) await call('agent.stop', task).catch(() => {})
    if (id) {
      // The CLI returns the latest six messages. Our fixtures have at most two turns.
      for (let i = 0; i < 8; i++) {
        const s = await call('agent.status', { id }).catch(() => null)
        if (!s || s.id !== id || s.messages.length > 4 || s.messages.some(m =>
          m.role === 'user' ? !scenarioRun.turns.some(t => t.text === m.content) : !owned.has(m.id))) break
        if (!s.busy) {
          report.cleaned = (await call('agent.remove', { id, confirm: true }).catch(() => null))?.removed === id
          break
        }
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
for (const group of selected) {
  const report = await exercise(group)
  console.log(JSON.stringify(report))
  if (!report.ok) process.exitCode = 1
  if (report.error || !report.cleaned || report.turns.some(t => t.status === 'failed')) break
}
