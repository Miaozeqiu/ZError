import type { AgentChatMessage, AgentChatSession } from './chatTypes'
import { parseToolArgs } from './toolArgs'
import { isWebsiteRuntimeToolName } from './websiteRuntime/protocol'

export const LOAD_AGENT_TOOLS = 'load_agent_tools'
// 网站名称没有附带网址时，首轮即可读取本地导航，不必先解锁工具或联网搜索。
const core = ['protect_credentials', 'read_agent_skill', 'browser_navigate', 'browser_home_shortcuts', 'web_search']
const browserCore = [
  'browser_get_state', 'browser_get_page', 'browser_find', 'browser_screenshot',
  'browser_click', 'browser_click_text', 'browser_hover', 'browser_type', 'browser_press', 'browser_set_checked',
  'browser_request_credentials', 'browser_wait', 'browser_go_back', 'browser_scroll', 'browser_select_option', 'browser_run_status',
  'browser_verify_operation', 'browser_finish', 'install_website_repository', 'read_agent_skill_file',
]
const extraBrowserTools = [
  'browser_select_tab', 'browser_open_tab', 'browser_close_tab',
  'browser_drag', 'browser_upload', 'browser_downloads', 'browser_dialog',
]
type NamedTool = { function: { name: string } }
const templateTools = ['run_file_script', 'list_import_templates', 'read_import_template', 'save_import_template']
function includeTemplateTools(selected: Set<string>) {
  if (templateTools.some(name => selected.has(name))) for (const name of templateTools) selected.add(name)
}

// 宿主注册表决定工具能否执行；此处只筛选本次提供给模型的参数定义。
export function modelAgentTools<T extends NamedTool>(available: T[], session?: AgentChatSession | null) {
  const selected = new Set(core)
  const siteTools = available.map(tool => tool.function.name).filter(isWebsiteRuntimeToolName)
  if (session?.browserId) {
    for (const name of browserCore) selected.add(name)
    // 站点工具可直接使用时，高级浏览器操作按需展开。普通网页仍给出完整的常用操作。
    if (!siteTools.length) for (const name of extraBrowserTools) selected.add(name)
    for (const name of ['browser_todo', 'browser_watch']) selected.add(name)
  }
  for (const name of siteTools) selected.add(name)
  // 当前任务已解锁的定义始终保留。新任务只继承上一轮最近使用的少量入口，
  // 避免整段对话的历史工具反复进入每次请求。执行权限仍取决于实时工具目录。
  const messages = session?.messages || []
  const latest = messages.at(-1)
  const active = latest?.role === 'assistant' && latest.status === 'streaming' ? latest : undefined
  let previous: AgentChatMessage | undefined
  for (let i = messages.length - (active ? 2 : 1); i >= 0; i--) {
    if (messages[i].role === 'assistant' && messages[i].kind !== 'tool') { previous = messages[i]; break }
  }
  const collect = (steps: AgentChatMessage['steps']) => {
    const names = new Set<string>()
    for (const step of steps) {
      if (step.status !== 'done') continue
      if (step.name === LOAD_AGENT_TOOLS) {
        const loaded = parseToolArgs(step.result || '').loaded
        if (Array.isArray(loaded)) for (const name of loaded) if (typeof name === 'string') names.add(name)
      } else if (step.kind === 'tool') {
        names.delete(step.name)
        names.add(step.name)
        if (step.name === 'get_file_info') {
          const templates = parseToolArgs(step.result || '').import_templates
          if (templates && typeof templates === 'object' && 'total' in templates && Number(templates.total) > 0) names.add('list_import_templates')
        }
      }
    }
    return [...names].filter(name => !selected.has(name))
  }
  if (previous) {
    const names = collect(previous.steps || [])
    const resumed = active?.run?.recoveredFrom && active.run.recoveredFrom === previous.run?.id
    for (const name of resumed ? names : names.slice(-4)) selected.add(name)
  }
  if (active) for (const name of collect(active.steps || [])) selected.add(name)
  const user = active ? messages.at(-2) : latest
  if (user?.role === 'user' && user.attachments?.some(item => item.kind === 'file')) {
    selected.add('get_file_info')
    selected.add('read_range')
  }
  includeTemplateTools(selected)
  const deferred = available.map(tool => tool.function.name).filter(name => !selected.has(name))
  const visible = available.filter(tool => selected.has(tool.function.name))
  if (!deferred.length) return visible
  return [...visible, {
    type: 'function' as const,
    function: {
      name: LOAD_AGENT_TOOLS,
      description: `加载工具定义后可直接调用。可加载：${deferred.join(',')}。`,
      parameters: { type: 'object', required: ['names'], additionalProperties: false, properties: {
        names: { type: 'array', minItems: 1, items: { type: 'string' } },
      } },
    },
  }]
}

export function loadAgentTools(available: NamedTool[], names: unknown) {
  const requested = new Set(Array.isArray(names) ? names : [])
  const current = available.map(tool => tool.function.name)
  const selected = new Set(current.filter(name => requested.has(name)))
  const unavailable = [...requested].filter(name => !selected.has(name))
  includeTemplateTools(selected)
  return JSON.stringify({
    loaded: current.filter(name => selected.has(name)),
    ...(unavailable.length ? { unavailable, hint: '未提供的站点工具须先打开对应网页并安装经验。其余工具可继续使用。' } : {}),
  })
}
