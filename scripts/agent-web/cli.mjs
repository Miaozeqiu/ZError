import { execFile } from 'node:child_process'
import { resolve } from 'node:path'

const cliTimeoutMs = 25_000

export function websiteTestCli(binary) {
  const cli = resolve(binary || 'src-tauri/target/debug/zerror-cli' + (process.platform === 'win32' ? '.exe' : ''))
  return function call(method, input = {}) {
    return new Promise((ok, fail) => {
      const child = execFile(cli, ['--no-start', 'call', method, '--json', '-'],
        { windowsHide: true, timeout: cliTimeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
          let row
          try {
            row = JSON.parse(stdout)
            if (!err && row.ok) return ok(row.result)
          } catch { /* Keep command output and user data out of the report. */ }
          const timeout = row?.code === 'timeout' || (!row && err?.killed === true && !err.code)
          fail(Object.assign(new Error('CLI 请求失败 ' + method), { timeout }))
        })
      child.stdin.on('error', () => fail(new Error('CLI 连接中断')))
      child.stdin.end(JSON.stringify(input))
    })
  }
}

// Retry only the status query, not the request that started the task.
// Count it separately and never reset the original per-turn deadline.
export async function fixtureStatus(call, task, report, deadline) {
  try {
    return await call('agent.status', task)
  } catch (error) {
    if (!error?.timeout || !task?.id || Date.now() + cliTimeoutMs > deadline) throw error
    report.statusRetries = (report.statusRetries || 0) + 1
    return call('agent.status', task)
  }
}

// A timed-out browser.open may already have created a tab. Never open
// another one. Only the running loopback fixture can attest the page load.
export async function openFixture(call, url, previous, waitForPage) {
  const start = Date.now()
  try {
    return await call('browser.open', { url })
  } catch (error) {
    if (!error?.timeout || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url)) throw error
    // Creating the tab and its first HTTP request are asynchronous. Give the
    // original request the same load window as a normal open. Never re-open.
    if (!await waitForPage()) throw error
    const tabs = (await call('browser.list')).filter(tab => tab.url === url)
    const [tab] = tabs
    if (tabs.length !== 1 || !tab.id || tab.title !== '演示工作台' || !Number.isFinite(tab.createdAt)
      || tab.createdAt < start || tab.createdAt > Date.now()) throw error
    const all = await call('agent.list')
    const owners = all.filter(session => session.browserId === tab.id)
    const [owner] = owners
    if (owners.length !== 1 || !owner.id || owner.title !== '127.0.0.1' || all.some(s => s.busy)
      || previous.some(s => s.id === owner.id || s.browserId === tab.id)) throw error
    const state = await call('agent.status', { id: owner.id })
    if (state.id !== owner.id || state.browserId !== tab.id || state.busy !== false || state.status !== 'idle'
      || !Array.isArray(state.messages) || state.messages.length) throw error
    return { id: tab.id, sessionId: owner.id, url, recoveredOpen: true }
  }
}
