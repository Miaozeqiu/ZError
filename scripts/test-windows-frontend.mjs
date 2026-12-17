// Run the production entry in a fresh browser profile. A valid installer and a
// working native CLI do not tell us whether the bundled Vue app can mount.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { preview } from 'vite'

const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
  .filter(Boolean).map(dir => join(dir, 'Microsoft/Edge/Application/msedge.exe')).find(path => existsSync(path))
if (!edge) throw new Error('Windows 前端启动测试需要 Microsoft Edge')
const profile = await mkdtemp(join(tmpdir(), 'zerror-mount-'))
let server
try {
  server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0, open: false } })
  const { port } = server.httpServer.address()
  const { stdout } = await promisify(execFile)(edge, [
    '--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--user-data-dir=' + profile, '--dump-dom', '--virtual-time-budget=4000', 'http://127.0.0.1:' + port,
  ], { windowsHide: true, timeout: 45000, maxBuffer: 8 * 1024 * 1024 })
  if (!/<div\b[^>]*\bid="app"[^>]*\bdata-v-app\b[^>]*>\s*<(?!\/div>)/.test(stdout) || !stdout.includes('<button')) {
    throw new Error('生产包启动失败，未找到挂载后的主界面和按钮。请检查入口脚本及分包依赖。')
  }
  console.log('Windows production frontend mounted successfully.')
} finally {
  await server?.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
