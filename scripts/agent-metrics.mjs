#!/usr/bin/env node
/** 统计已有日志中的网页操作回执，或汇总本机网页回归测试。 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { browserToolSignal, createAgentMetrics, finishAgentMetrics, noteAgentRow } from './agent-metrics-core.mjs'

if (process.argv[2] === '--web' || process.argv[2] === '--acceptance') {
  const { webRunSummary, readWebResults } = await import('./agent-web/summary.mjs')
  const { webAcceptance } = await import('./agent-web/acceptance.mjs')
  try {
    const rows = process.argv.slice(3).flatMap(file => readWebResults(readFileSync(file, 'utf8')))
    const acceptance = process.argv[2] === '--acceptance'
    const report = acceptance ? webAcceptance(rows) : webRunSummary(rows)
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = (acceptance ? report.ok : report.passed === report.totalRuns) ? 0 : 1
  } catch {
    console.error('无法读取回归结果。请提供 test-agent-web.mjs 输出的 JSONL 文件。')
    process.exitCode = 2
  }
} else {
  reportLogs()
}

function reportLogs() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const dir = resolve(root, 'logs/agent-chat')
  const files = (existsSync(dir) ? readdirSync(dir) : []).filter(
    name => name.endsWith('-model-io.jsonl') || (name.startsWith('browser-') && name.endsWith('.jsonl')),
  )

  const sessions = new Map()
  const toolFails = new Map()
  let guardHits = 0
  let missingTools = 0

  const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1)
  const agentMetrics = createAgentMetrics()

  for (const name of files) {
    const lines = readFileSync(resolve(dir, name), 'utf8').split('\n').filter(Boolean)
    for (const line of lines) {
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      noteAgentRow(agentMetrics, row, name)
      const id = String(row.sessionId || row.session || name)
      const bucket = sessions.get(id) || { rounds: 0, outcome: '' }
      if (row.kind === 'model_request') bucket.rounds += 1
      const event = browserToolSignal(row)
      if (event?.unavailable) missingTools += 1
      if (event?.failed) bump(toolFails, event.name)
      if (event?.outcome) bucket.outcome = event.outcome
      if (row.type === 'tool_end' && /当前页 eval 只读|不要用页面脚本|已有解析卡/.test(String(row.error || '')))
        guardHits += 1
      if (row.type === 'turn_end' && ['stopped', 'interrupted'].includes(row.status)) bucket.outcome = 'terminated'
      sessions.set(id, bucket)
    }
  }

  const outcomes = { done: 0, blocked: 0, terminated: 0, open: 0 }
  for (const bucket of sessions.values()) outcomes[bucket.outcome || 'open'] += 1
  const report = {
    files: files.length,
    sessions: sessions.size,
    ...finishAgentMetrics(agentMetrics),
    outcomes,
    missingToolCalls: missingTools,
    guardHits,
    toolFails: Object.fromEntries([...toolFails.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)),
    rounds: [...sessions.values()].map(item => item.rounds).sort((a, b) => a - b),
  }
  console.log(JSON.stringify(report, null, 2))
}
