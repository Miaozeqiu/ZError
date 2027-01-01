import type { AgentChatAttachment, AgentChatMessage, AgentChatSession } from './chatTypes'
import { parseToolArgs } from './toolArgs'
import { isWebsiteRuntimeToolName } from './websiteRuntime/protocol'
import { initialWebsiteTools, type WebsiteToolLookup } from './websiteRuntime/toolSelection'
import { plainWebPage } from './plainWebPage'
import { usablePage } from '../model/browserEvidence'
import { singleClickRef } from './core/clickReview'
import { freshObservation } from './core/run'
import { invalidatesPageProof } from './core/browserEffects'
import { cachedPageSnap, PAGE_SNAP_FRESH_MS } from '../browser/engine/pageSnap'
import { goalTextFrom, taskGoalMessages } from './taskGoals'
import { mayRevealAccountMenu } from './logoutObservation'
import { clickExclusion, excludedControls } from './clickExclusion'
import { visualObservationHint } from './visualObservation'

export const LOAD_AGENT_TOOLS = 'load_agent_tools'
// 网站名称没有附带网址时，首轮即可读取本地导航，不必先解锁工具或联网搜索。
const core = ['protect_credentials', 'read_agent_skill', 'browser_navigate', 'browser_home_shortcuts', 'web_search',
  'question_server', 'generate_image']
const browserCore = [
  'browser_get_page', 'browser_find', 'browser_click', 'browser_type',
  'browser_scroll', 'browser_request_credentials',
  'install_website_repository', 'read_agent_skill_file',
]
type NamedTool = { function: { name: string; description?: string } }
const templateTools = ['run_file_script', 'list_import_templates', 'read_import_template', 'save_import_template']
// 组名与具体名称共用 names 参数。新工具未分组时仍按原名可发现。
// 这里只描述用途，实际可用性始终以当前注册表为准。
const groups: Record<string, string[]> = {
  文件: ['get_file_info', 'read_range'],
  导入模板: templateTools,
  目录: ['list_folders', 'get_folder_info', 'create_folder', 'rename_folder', 'move_folder', 'delete_folder'],
  本地查题: ['list_questions', 'search_questions'],
  本机题库服务: ['question_server', 'get_question_server_config'],
  本地存题: ['move_questions', 'save_questions', 'update_question', 'update_question_metrics'],
  练习错题: ['list_recent_wrong_questions', 'get_practice_history', 'add_practice_note', 'present_quiz'],
  应用内校园题库课程: ['get_campus_status', 'list_campus_courses', 'create_campus_course', 'rename_campus_course'],
  校园试卷: ['list_campus_papers', 'create_campus_paper', 'update_campus_paper', 'set_campus_paper_archived', 'reorder_campus_paper_questions'],
  校园题目: ['list_campus_uncategorized_questions', 'list_campus_questions', 'search_campus_questions', 'check_campus_question_duplicate', 'list_campus_tags', 'save_campus_questions', 'update_campus_question'],
  科目: ['list_subjects', 'get_subject', 'create_subject', 'rename_subject', 'delete_subject', 'attach_study_subject', 'detach_study_subject', 'merge_subjects', 'split_subject'],
  查看图谱: ['get_knowledge_graph', 'focus_knowledge_graph', 'open_knowledge_graph', 'list_knowledge_questions', 'evaluate_study_progress'],
  编辑图谱: ['set_knowledge_graph', 'patch_knowledge_graph', 'link_questions_to_knowledge'],
  对话历史: ['search_conversation_history', 'read_conversation_history'],
  技能: ['list_agent_skills', 'read_agent_skill', 'read_agent_skill_file', 'write_agent_skill_file', 'reset_agent_skill_file'],
  网站经验: ['set_website_icon', 'install_website_repository', 'browser_site_graph', 'browser_workflows'],
  标签页: ['browser_select_tab', 'browser_open_tab', 'browser_close_tab', 'browser_reload', 'browser_go_back', 'browser_go_forward'],
  上传下载: ['browser_upload', 'browser_downloads', 'browser_dialog'],
  页面观察: ['browser_get_state', 'browser_get_page', 'browser_find', 'browser_screenshot', 'browser_eval', 'browser_wait'],
  页面操作: ['browser_click', 'browser_click_text', 'browser_hover', 'browser_select_option', 'browser_drag', 'browser_type', 'browser_press', 'browser_scroll', 'browser_speech_input'],
  登录核验: ['browser_request_credentials', 'browser_set_checked', 'browser_verify_operation'],
  视频监控: ['browser_watch', 'browser_course_plan'],
  任务进度: ['browser_run_status', 'browser_todo', 'browser_finish'],
}
const groupByName = new Map(Object.entries(groups).flatMap(([group, names]) => names.map(name => [name, group] as const)))

export const agentToolGroup = (name: string) => groupByName.get(name)

const pageReads = new Set(['browser_get_page', 'browser_click', 'browser_screenshot'])
const finishActions = new Set(['browser_click', 'browser_click_text', 'browser_select_tab', 'browser_navigate', 'browser_type'])
const tabActions = new Set(['browser_navigate', 'browser_open_tab', 'browser_select_tab', 'browser_close_tab',
  'browser_go_back', 'browser_go_forward', 'browser_click', 'browser_click_text'])

// This only changes recommendations. Never remove search or navigation
// because a phrase in the goal resembles a single-page query.
function currentRead(active: AgentChatMessage | undefined, browserId: string, url: string) {
  if (!active || active.run?.needsObservation || active.run?.operations?.some(op => op.state === 'pending' || op.state === 'uncertain')
    || active.todos?.some(todo => todo.status === 'pending')) return false
  const last = [...(active.steps || [])].reverse().find(step => pageReads.has(step.name) || invalidatesPageProof(step) || isWebsiteRuntimeToolName(step.name))
  if (!last?.id || last.status !== 'done' || !pageReads.has(last.name)) return false
  const result = parseToolArgs(last.result || '')
  if (!usablePage(result) || result.url !== url || typeof result.snapshot !== 'string' || !result.snapshot.trim()) return false
  if (last.name === 'browser_click') {
    if (!result.disclosure || typeof result.disclosure !== 'object' || Array.isArray(result.disclosure)) return false
    const proof = result.disclosure as Record<string, unknown>
    return result.ok === true && !result.navigated && !result.popupNavigation && proof.revealed === true
      && proof.call === last.id && proof.browserId === browserId && freshObservation(proof.at) &&
      !!proof.ref && proof.ref === singleClickRef(parseToolArgs(last.arguments || ''))
  }
  return result.observation_id === last.id && result.observed_browser_id === browserId && freshObservation(result.observed_at)
}

function includeTemplateTools(selected: Set<string>) {
  if (templateTools.some(name => selected.has(name))) for (const name of templateTools) selected.add(name)
}

function returnedLocalQuestions(step: AgentChatMessage['steps'][number]) {
  if (step.status !== 'done' || (step.name !== 'list_questions' && step.name !== 'search_questions')) return false
  const result = parseToolArgs(step.result || '')
  if (result.error || result.ok === false || result.found === false) return false
  const valid = (id: unknown) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0
  return valid(result.id) || (Array.isArray(result.questions) && result.questions.some(row => valid(row?.id)))
}

// 宿主注册表决定工具能否执行；此处只筛选本次提供给模型的参数定义。
export function modelAgentTools<T extends NamedTool>(available: T[], session?: AgentChatSession | null,
  draft?: { content: string; attachments?: AgentChatAttachment[] }, resolve?: WebsiteToolLookup, pageUrl = '', vision = false,
  retry: ReadonlySet<string> = new Set()) {
  const selected = new Set(core)
  let observedControls: NonNullable<ReturnType<typeof cachedPageSnap>>['refs'] | undefined
  const siteTools = available.map(tool => tool.function.name).filter(isWebsiteRuntimeToolName)
  if (session?.browserId) {
    for (const name of browserCore) selected.add(name)
    const snap = cachedPageSnap(session.browserId)
    if (pageUrl && snap?.url === pageUrl && snap.httpStatus === 403) selected.add('browser_finish')
    // Promote definitions from structured host observations, never from
    // tool names embedded in page text. No promotion executes a command.
    if (pageUrl && snap?.url === pageUrl && !snap.httpStatus && !snap.protectedSnapshot &&
      !snap.sensitive && !snap.captcha && Date.now() - snap.at <= PAGE_SNAP_FRESH_MS) {
      if (!snap.busy) {
        observedControls = snap.refs
        if (mayRevealAccountMenu(snap.refs)) selected.add('browser_hover')
      }
      if (snap.busy) selected.add('browser_wait')
      else for (const ref of snap.refs) {
        if (ref.disabled) continue
        if (ref.nativeSelect) selected.add('browser_select_option')
        if (ref.role === 'menuitem') selected.add('browser_hover')
        if ((ref.role === 'checkbox' || ref.role === 'radio') && typeof ref.checked === 'boolean') selected.add('browser_set_checked')
      }
    }
    if (session.browserIds?.some(id => id && id !== session.browserId)) selected.add('browser_select_tab')
    if (siteTools.length) {
      selected.add('browser_set_checked')
      selected.add('browser_verify_operation')
      selected.add('browser_finish')
    }
  }
  // 当前任务已解锁的定义始终保留。新任务只继承上一轮最近使用的少量入口，
  // 避免整段对话的历史工具反复进入每次请求。执行权限仍取决于实时工具目录。
  const messages = session?.messages || []
  const latest = messages.at(-1)
  const active = latest?.role === 'assistant' && latest.status === 'streaming' ? latest : undefined
  const last = active ? messages.at(-2) : latest
  const user = draft || (last?.role === 'user' ? last : undefined)
  const inputs = !draft && active?.run?.recoveredFrom ? taskGoalMessages(messages, active.id) : []
  const goal = inputs.length ? goalTextFrom(inputs) : user?.content || ''
  const excluded = session?.browserId && clickExclusion(inputs.length ? inputs : goal)
  const clicksExcluded = !!(excluded && (excluded('') || (observedControls && excludedControls(excluded, observedControls).only)))
  const visualHint = vision && active && session?.browserId && !siteTools.length
    ? visualObservationHint(session.browserId, pageUrl, goal, active) : ''
  if (visualHint) selected.add('browser_screenshot')
  // The Skill index and its reader stay available for any question. Hide
  // optional site setup only after the host has actually observed a plain page.
  const readingPage = !!session?.browserId && !siteTools.length && plainWebPage({
    url: pageUrl, browserId: session.browserId, hasAttachments: Boolean(user?.attachments?.length),
  }, active?.steps) && currentRead(active, session.browserId, pageUrl)
  if (readingPage) {
    selected.delete('install_website_repository')
    selected.delete('read_agent_skill_file')
  }
  const initial = session?.browserId && !user?.attachments?.length
    ? initialWebsiteTools(siteTools, active, resolve) : siteTools
  for (const name of initial) selected.add(name)
  let previous: AgentChatMessage | undefined
  for (let i = messages.length - (active ? 2 : 1); i >= 0; i--) {
    if (messages[i].role === 'assistant' && messages[i].kind !== 'tool') { previous = messages[i]; break }
  }
  const localResult = active?.steps?.some(returnedLocalQuestions) || previous?.steps?.some(returnedLocalQuestions)
  if (localResult || user?.attachments?.some(item => item.kind === 'folder')) {
    selected.add('search_questions')
    selected.add('list_questions')
    if (localResult) selected.add('update_question')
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
      && active.run.goalMessageId === previous.run?.goalMessageId
    for (const name of resumed ? names : names.slice(-4)) selected.add(name)
  }
  if (readingPage) selected.delete('browser_home_shortcuts')
  if (active) for (const name of collect(active.steps || [])) selected.add(name)
  let lookingUpReference = false
  // 继续当前流程所需的下一步随回执提供，避免为确认、监控收尾再跑一轮发现。
  if (session?.browserId) {
    const typed = active?.steps?.at(-1)
    if (typed?.name === 'browser_type' && typed.status === 'done') {
      const receipt = parseToolArgs(typed.result || '')
      if (receipt.ok && receipt.filled === true && receipt.searchField === true) selected.add('browser_press')
    }
    const recent = [...(active?.steps || [])].reverse()
    const siteStep = recent.find(step => siteTools.includes(step.name))
    if (siteStep?.status === 'done') {
      const receipt = parseToolArgs(siteStep.result || '')
      const data = receipt.result
      if (receipt.ok === true && data && typeof data === 'object' && 'questions' in data
        && Array.isArray(data.questions) && data.questions.length) {
        if (data.questions.some(q => q?.visual === true && q.supported === false)) selected.add('browser_screenshot')
        const sinceRead = recent.slice(0, recent.indexOf(siteStep))
        lookingUpReference = sinceRead.some(step => step.name === 'web_search' && step.status === 'done')
          && !sinceRead.some(step => tabActions.has(step.name))
        if (lookingUpReference) selected.add('browser_open_tab')
      }
    }
    if (active?.steps?.some(step => step.name === 'browser_request_credentials' && step.status === 'done')) {
      selected.add('browser_set_checked')
    }
    if (active?.run?.operations?.some(op => op.state === 'uncertain' || op.state === 'pending')
      || active?.run?.deferredOperations?.some(op => op.browserId === session.browserId)) {
      selected.add('browser_run_status')
      selected.add('browser_verify_operation')
    }
    if (selected.has('browser_watch') || selected.has('browser_course_plan') || active?.awaitingVideo
      || active?.steps?.some(step => step.receipt?.read_only && (step.receipt.result?.complete === false || step.receipt.result?.loggedIn === false))
      || active?.steps?.some(step => step.status === 'done' && finishActions.has(step.name))) {
      selected.add('browser_finish')
    }
  }
  if (user?.attachments?.some(item => item.kind === 'file')) {
    selected.add('get_file_info')
    selected.add('read_range')
  }
  // A validation failure should not cost a separate schema lookup. Resolve
  // the name against the current registry; never restore a stale definition.
  for (const name of retry) if (name !== LOAD_AGENT_TOOLS) selected.add(name)
  includeTemplateTools(selected)
  const directory = new Set<string>()
  const registry = new Map(available.map(tool => [tool.function.name, tool]))
  if (clicksExcluded) {
    // Only prune this request's schemas. The dispatch layer checks the actual target.
    registry.delete('browser_click')
    registry.delete('browser_click_text')
  }
  for (const name of registry.keys()) {
    if (selected.has(name)) continue
    directory.add(groupByName.get(name) || name)
  }
  // 常用定义在前，本轮新加载的参数追加在后。
  const visible: T[] = []
  for (const name of selected) {
    const tool = registry.get(name)
    if (!tool) continue
    const hint = name === 'browser_screenshot' ? visualHint
      : name === 'browser_navigate' && lookingUpReference && registry.has('browser_open_tab')
        ? '本操作会离开答题页。查外部资料请用 browser_open_tab，查完用 browser_select_tab 返回原页。'
      : name === 'browser_find' && readingPage ? '仅查快照缺项或冲突。目标记录和所需字段已显示就直接回答，不重复查找。' : ''
    visible.push(hint
      ? { ...tool, function: { ...tool.function, description: hint + (tool.function.description || '') } }
      : tool)
  }
  if (!directory.size) return visible
  const lookupOnly = readingPage && clicksExcluded
  const menu = [...directory].filter(group => !lookupOnly || group !== '页面操作')
  return [...visible, {
    type: 'function' as const,
    function: {
      name: LOAD_AGENT_TOOLS,
      description: (lookupOnly ? '已见操作控件均被用户排除。仅凭文字即可核对的记录请直接答复，缺项请说明。' : '')
        + `填工具名或组名，已知参数可直接调用。可选 ${menu.join('、')}`,
      parameters: { type: 'object', required: ['names'], additionalProperties: false, properties: {
        names: { type: 'array', minItems: 1, items: { type: 'string' } },
      } },
    },
  }]
}

export function loadAgentTools(available: NamedTool[], names: unknown) {
  const requested = new Set(Array.isArray(names) ? names : [])
  const current = available.map(tool => tool.function.name)
  const selected = new Set<string>()
  const matched = new Set<string>()
  for (const name of current) {
    const group = groupByName.get(name)
    // 旧对话可能仍按原组名请求加载。
    if (group === '应用内校园题库课程' && requested.has('校园课程')) {
      matched.add('校园课程')
      selected.add(name)
    }
    if (requested.has(name)) matched.add(name)
    if (group && requested.has(group)) matched.add(group)
    if (requested.has(name) || (group && requested.has(group))) selected.add(name)
  }
  const unavailable = [...requested].filter(name => !matched.has(name))
  includeTemplateTools(selected)
  return JSON.stringify({
    loaded: current.filter(name => selected.has(name)),
    ...(unavailable.length ? { unavailable, hint: '未提供的站点工具须先打开对应网页并安装经验。其余工具可继续使用。' } : {}),
  })
}
