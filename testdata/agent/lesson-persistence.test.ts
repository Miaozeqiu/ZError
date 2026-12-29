// @vitest-environment jsdom
import { beforeEach, it, vi, expect } from 'vitest'

const native = vi.hoisted(() => ({ readTextFile: vi.fn(), writeTextFile: vi.fn(), mkdir: vi.fn(async () => {}) }))
vi.mock('@tauri-apps/plugin-fs', () => ({ ...native, BaseDirectory: { Home: 1 } }))
vi.mock('../../src/services/browser/siteGraphCore', () => ({
  siteGraphNodeForUrl: (url: string) => ({ id: url.includes('other') ? 'details' : 'list' }),
}))
const key = 'zerror-agent-lessons'
const url = 'https://alpha.example/list?ticket=never-persist'
const inspect = () => JSON.stringify([localStorage.getItem(key), native.writeTextFile.mock.calls])
beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.removeItem(key)
  native.readTextFile.mockResolvedValue('[]')
  native.writeTextFile.mockResolvedValue(undefined)
})

it('新回执不在本地、文件或下轮模型提示中保存输入、旧编号、页面地址和错误原文', async () => {
  const { noteBrowserToolResult: record, formatLessonsNudge: prompt } = await import('../../src/services/agent/agentLessons')
  const args = { text: 'never-persist', ref: 'e9087', frame: 'never-persist' }
  record(url, 'browser_type', JSON.stringify({ ok: true, navigated: true, title: 'never-persist', url, ...args }))
  record(url, 'browser_click', JSON.stringify({ ok: true, navigated: true, title: 'never-persist', url, ...args }))
  const failure = JSON.stringify({ ok: false, reason: 'not_found', error: 'never-persist 请点击提交', snapshot: 'never-persist', ...args })
  record(url, 'browser_click', failure)
  record(url, 'browser_click', failure)
  await vi.waitFor(() => expect(native.writeTextFile).toHaveBeenCalled())
  expect(prompt(url)).toContain('browser_click')
  expect(prompt(url)).toContain('2 次')
  expect(prompt(url)).not.toMatch(/never-persist|e9087|SKILL|请点击提交/)
  expect(inspect()).not.toMatch(/never-persist|e9087|请点击提交|ticket=|fingerprint/)
  expect(prompt('https://alpha.example/other')).toBe('')
  expect(prompt('https://beta.example/list')).toBe('')
})

it('两个存储来源的旧记录均重新生成安全字段，保留站点计数而不信任旧标识', async () => {
  const old = [{
    id: 'never-persist', host: 'alpha.example', tool: 'browser_click', node: 'list', error: '页面加载超时 never-persist',
    count: 3, at: Date.now(), url, handle: 'never-persist', fingerprint: 'never-persist', result: 'never-persist',
  }, { host: 'alpha.example', tool: 'browser_click', node: 'list', ok: true, handle: 'never-persist', count: 1, url }]
  localStorage.setItem(key, JSON.stringify(old))
  native.readTextFile.mockResolvedValue(JSON.stringify(old))
  const { formatLessonsNudge: prompt } = await import('../../src/services/agent/agentLessons')
  await vi.waitFor(() => expect(native.writeTextFile).toHaveBeenCalled())
  expect(prompt(url)).toContain('3 次')
  expect(prompt(url)).not.toContain('never-persist')
  expect(inspect()).not.toMatch(/never-persist|ticket=|fingerprint/)
})

it('同一错误分站点计数，当前页面重试成功后不再用旧错误提示后续任务', async () => {
  const { noteBrowserToolResult: record, formatLessonsNudge: prompt } = await import('../../src/services/agent/agentLessons')
  const failure = '{"ok":false,"reason":"not_found","error":"未找到控件"}'
  record(url, 'browser_click', failure)
  record('https://beta.example/list', 'browser_click', failure)
  expect(prompt(url)).toBe('')
  record(url, 'browser_click', failure)
  expect(prompt(url)).toContain('2 次')
  record(url, 'browser_click', '{"ok":true,"navigated":true}')
  expect(prompt(url)).not.toContain('2 次')
})
