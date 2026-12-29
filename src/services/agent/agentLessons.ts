import { siteGraphNodeForUrl } from '../browser/siteGraphCore'

// Automatic hints are shared across tasks. Keep only stable categories, never
// form values, error text, URLs, frame IDs, locators or old tool arguments.
const reasons = {
  playback: '当前是播放页',
  loading: '页面尚未就绪',
  target: '未找到唯一可操作的目标',
  stale: '页面或控件已变化',
  network: '网页连接不稳定',
  permission: '操作权限不足',
  other: '操作未成功',
}
type Category = keyof typeof reasons | 'navigated'
export type AgentLesson = {
  id: string
  host: string
  tool: string
  category: Category
  node?: string
  count: number
  at: number
}

const STORAGE_KEY = 'zerror-agent-lessons'
const CONFIG_FILE = '.local/share/zerror/agent-lessons.json'
const MAX_LESSONS = 40
const validTool = /^browser_(click|click_text|type|navigate|hover|press|scroll|drag|select_option|set_checked|reload|find|get_page|screenshot|eval|watch|open_tab|go_back|go_forward)$/

const normalizedHost = (value: string) => {
  const host = value.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  // Loopback ports can host unrelated development sites.
  return host.length <= 253 && !/^127\./.test(host) && /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/.test(host) ? host : ''
}

const scopeFor = (url: string) => {
  try {
    const parsed = new URL(url)
    if (!/^https?:$/.test(parsed.protocol)) return
    const host = normalizedHost(parsed.hostname)
    if (!host) return
    const node = siteGraphNodeForUrl(url)?.id
    return { host, node: node && /^[\w-]{1,48}$/.test(node) ? node : undefined }
  } catch { return }
}

function failureCategory(message: string): keyof typeof reasons {
  if (/当前是播放页/.test(message)) return 'playback'
  if (/not_found|ambiguous|covered|disabled|未找到|多个匹配|遮挡|禁用/i.test(message)) return 'target'
  if (/stale|失效|已替换|已变化|过期/i.test(message)) return 'stale'
  if (/loading|加载中|尚未就绪/.test(message)) return 'loading'
  if (/timeout|network|断开|超时|网络/i.test(message)) return 'network'
  if (/denied|权限不足|未授权/i.test(message)) return 'permission'
  return 'other'
}

// Rebuild legacy records as well, including their old IDs which could contain
// arguments. A page cannot choose the text of a future system prompt.
function asLesson(raw: unknown): AgentLesson | undefined {
  if (!raw || typeof raw !== 'object') return
  const row = raw as Record<string, unknown>
  const host = normalizedHost(String(row.host || ''))
  const tool = String(row.tool || '')
  if (!host || !validTool.test(tool)) return
  const node = typeof row.node === 'string' && /^[\w-]{1,48}$/.test(row.node) ? row.node : undefined
  const category: Category = row.category === 'navigated' || row.ok === true ? 'navigated'
    : typeof row.category === 'string' && Object.hasOwn(reasons, row.category) ? row.category as keyof typeof reasons
    : failureCategory(String(row.error || ''))
  const count = Number.isSafeInteger(row.count) && Number(row.count) > 0 ? Number(row.count) : 1
  const at = Number.isSafeInteger(row.at) ? Number(row.at) : Date.now()
  return { id: [host, node, tool, category].join(':'), host, tool, category, node, count, at }
}

function normalize(data: unknown) {
  const rows = new Map<string, AgentLesson>()
  if (Array.isArray(data)) for (const value of data) {
    const row = asLesson(value)
    if (!row) continue
    const previous = rows.get(row.id)
    if (previous) {
      row.count = Math.min(Number.MAX_SAFE_INTEGER, previous.count + row.count)
      row.at = Math.max(previous.at, row.at)
    }
    rows.set(row.id, row)
  }
  return [...rows.values()].sort((a, b) => a.at - b.at).slice(-MAX_LESSONS)
}

let lessons: AgentLesson[] = []
const local = () => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(lessons)) } catch { /* unavailable */ }
}
try {
  const data = localStorage.getItem(STORAGE_KEY)
  if (data) {
    lessons = normalize(JSON.parse(data))
    local()
  }
} catch { /* unavailable */ }

let revision = 0
let writes = Promise.resolve()
function persist(next: AgentLesson[]) {
  lessons = next.slice(-MAX_LESSONS)
  local()
  const saved = ++revision
  writes = writes.then(async () => {
    if (saved !== revision) return
    const { writeTextFile, mkdir, BaseDirectory } = await import('@tauri-apps/plugin-fs')
    await mkdir('.local/share/zerror', { baseDir: BaseDirectory.Home, recursive: true }).catch(() => undefined)
    await writeTextFile(CONFIG_FILE, JSON.stringify(lessons), { baseDir: BaseDirectory.Home })
  }).catch(() => undefined)
}

void import('@tauri-apps/plugin-fs').then(async ({ readTextFile, BaseDirectory }) => {
  try {
    const data = JSON.parse(await readTextFile(CONFIG_FILE, { baseDir: BaseDirectory.Home }))
    if (!Array.isArray(data) || revision || !data.length) return
    const normalized = normalize(data)
    if (JSON.stringify(data) !== JSON.stringify(normalized)) persist(normalized)
    else { lessons = normalized; local() }
  } catch {
    if (!revision && lessons.length) persist(lessons)
  }
}).catch(() => undefined)

export function noteBrowserToolResult(url: string, tool: string, raw: string) {
  if (!validTool.test(tool)) return
  const scope = scopeFor(url)
  if (!scope) return
  let body: Record<string, unknown>
  try { body = JSON.parse(raw) } catch { return }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return
  const failed = body.ok === false || (body.ok !== true && Boolean(body.error))
  const same = (row: AgentLesson) => row.host === scope.host && row.node === scope.node && row.tool === tool
  const cleared = () => lessons.filter(row => !same(row) || row.category === 'navigated')
  if (!failed) {
    if (body.snapshotStale || body.empty || body.busy || body.loading || body.denied || body.dispatched === false) return
    if (body.ok !== true && !(tool === 'browser_get_page' && typeof body.snapshot === 'string' && body.snapshot.trim())) return
    if (!scope.node || (tool !== 'browser_navigate' && body.navigated !== true)) {
      const next = cleared()
      if (next.length !== lessons.length) persist(next)
      return
    }
  }
  const category = failed ? failureCategory([body.reason, body.error, body.hint].join(' ').slice(0, 512)) : 'navigated'
  const row = asLesson({ ...scope, tool, category })
  if (!row) return
  const previous = lessons.find(item => item.id === row.id)
  if (previous) row.count = Math.min(Number.MAX_SAFE_INTEGER, previous.count + 1)
  persist([...(failed ? lessons : cleared()).filter(item => item.id !== row.id), row])
}

function forPage(url: string) {
  const scope = scopeFor(url)
  return scope ? lessons.filter(row => row.host === scope.host && row.node === scope.node).reverse() : []
}
export const lessonsForUrl = (url: string) => forPage(url).filter(row => row.category !== 'navigated' && row.count >= 2).slice(0, 5)
export const winsForUrl = (url: string) => forPage(url).filter(row => row.category === 'navigated').slice(0, 4)

export const formatLessonsNudge = (url: string) => {
  const fails = lessonsForUrl(url)
  if (!fails.length) return ''
  const items = fails.map(({ tool, category, count }) => tool + '：' + reasons[category as keyof typeof reasons] + '（' + count + ' 次）')
  const playback = fails.some(row => row.category === 'playback') ? '确认本次目标正在播放后再用 browser_watch。' : ''
  return '【同类页面历史】' + items.join('，') + '。以本次页面和操作回执为准，结果不确定先核对，不重复提交。' + playback
}
