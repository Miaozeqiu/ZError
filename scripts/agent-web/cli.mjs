import { execFile } from 'node:child_process'
import { resolve } from 'node:path'

export function websiteTestCli(binary) {
  const cli = resolve(binary || 'src-tauri/target/debug/zerror-cli' + (process.platform === 'win32' ? '.exe' : ''))
  return function call(method, input = {}) {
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
}
