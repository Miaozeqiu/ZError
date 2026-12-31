import type { AgentChatAttachment, AgentChatMessage, AgentChatSession } from './chatTypes'
import { parseToolArgs } from './toolArgs'
import { isWebsiteRuntimeToolName } from './websiteRuntime/protocol'
import { initialWebsiteTools, type WebsiteToolLookup } from './websiteRuntime/toolSelection'
import { plainWebPage } from './plainWebPage'
import { reviewObservationId } from './observationReview'
import { cachedPageSnap, PAGE_SNAP_FRESH_MS } from '../browser/engine/pageSnap'
import { taskGoalText } from './taskGoals'
import { clickExclusion, excludedControls } from './clickExclusion'
import { visualObservationHint } from './visualObservation'
import { productHelp, requestedServerAction } from './productHelp'

export const LOAD_AGENT_TOOLS = 'load_agent_tools'
// 网站名称没有附带网址时，首轮即可读取本地导航，不必先解锁工具或联网搜索。
const core = ['protect_credentials', 'read_agent_skill', 'browser_navigate', 'browser_home_shortcuts', 'web_search']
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

// A host-confirmed read can still be partial. Keep page interaction and
// discovery by name, without advertising unrelated workflows as next steps.
const pageGroups = new Set(['页面观察', '页面操作', '标签页', '任务进度'])
function reviewingPageContent(active: AgentChatMessage, goal: string, browserId: string, url: string, clicksExcluded: boolean) {
  if (active.run?.needsObservation || active.run?.operations?.some(op => op.state === 'pending' || op.state === 'uncertain')
    || active.todos?.some(item => item.status === 'pending') || /联网|搜索|跨站|其他网站|其它网站|图谱|历史对话|本地文件|题库|web search/i.test(goal)) return false
  // A passive re-read can supersede the click's observation ID. Use the
  // same whole-turn proof as completion, including any newer invalidation.
  // A plain text query can end on the first read when the only controls
  // are actions the user has excluded. Never infer this from page prose.
  return (clicksExcluded || active.steps.some(step => step.name === 'browser_click' && step.status === 'done'))
    && !!reviewObservationId(goal, active.steps, browserId, url)
}

function includeTemplateTools(selected: Set<string>) {
  if (templateTools.some(name => selected.has(name))) for (const name of templateTools) selected.add(name)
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
      if (!snap.busy) observedControls = snap.refs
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
  const goal = (!draft && active?.run?.recoveredFrom && taskGoalText(messages, active.id)) || user?.content || ''
  const help = productHelp(goal, messages)
  const serverAction = requestedServerAction(user?.content || '', messages)
  if (serverAction) selected.add('question_server')
  else if (help.server) selected.add('get_question_server_config')
  const localBank = /本机|本地|folder_id/i.test(goal)
  const campusBank = /校园题库|校库|campus_question_id/i.test(goal)
  if ((!campusBank || localBank) && /题库\s*(?:HTTP\s*)?服务|(?:OCS|本机题库|本地题库).{0,10}(?:端口|地址|启动|开启|停止|关闭|状态)|(?:启动|开启|停止|关闭).{0,8}(?:OCS|本机题库|本地题库)/i.test(goal)) {
    selected.add('question_server')
  }
  const editQuestion = /(?:改|修正|更正|纠正|编辑|更新|更换|清空).{0,30}(?:题|答案|选项)|(?:题|答案|选项).{0,40}(?:编辑|改|更正|纠正|更新|换成|清空)/.test(goal)
  if (editQuestion && (localBank || (!campusBank && !/网页|作业|测验|试卷|考试|练习|答题卡/.test(goal)))) {
    selected.add('search_questions')
    selected.add('list_questions')
    selected.add('update_question')
  }
  const excluded = session?.browserId && clickExclusion(goal)
  const clicksExcluded = !!(excluded && (excluded('') || (observedControls && excludedControls(excluded, observedControls).only)))
  const visualHint = vision && active && session?.browserId && !siteTools.length
    ? visualObservationHint(session.browserId, pageUrl, goal, active) : ''
  if (visualHint) selected.add('browser_screenshot')
  // Navigation already resolves matching repositories. Do not suggest a speculative
  // install on a generic page. Explicit requests, failed installs and tools loaded
  // by the model still have their normal schemas and registry checks.
  let readingPage = false
  let reviewingContent = false
  if (session?.browserId && !siteTools.length && plainWebPage({
    url: pageUrl, text: goal, hasAttachments: Boolean(user?.attachments?.length),
  }, active?.steps)) {
    selected.delete('install_website_repository')
    selected.delete('read_agent_skill')
    selected.delete('read_agent_skill_file')
    if (!/导航|快捷|书签|入口|首页|站点|官网|打开|访问|前往|https?:|bookmark|shortcut|home\s?page|\bopen\b/i.test(goal)) {
      const lastRead = [...(active?.steps || [])].reverse().find(step => /^browser_(get_page|click|find|screenshot|select_tab|navigate|open_tab)$/.test(step.name))
      if (lastRead?.status === 'done' && /^browser_(get_page|click|find|screenshot)$/.test(lastRead.name)) {
        const result = parseToolArgs(lastRead.result || '')
        // A successful browser_get_page can return the snapshot directly.
        const read = lastRead.name === 'browser_get_page' && typeof result.snapshot === 'string' && Boolean(result.snapshot.trim())
        readingPage = (read || result.ok === true) && result.ok !== false && result.url === pageUrl && !result.snapshotStale && !result.error
          && (!result.observed_browser_id || result.observed_browser_id === session.browserId)
        if (readingPage && active && reviewingPageContent(active, goal, session.browserId, pageUrl, clicksExcluded)) {
          reviewingContent = true
          selected.delete('web_search')
          selected.delete('browser_navigate')
        }
      }
    }
  }
  const initial = session?.browserId && !user?.attachments?.length
    ? initialWebsiteTools(siteTools, goal, active, resolve) : siteTools
  for (const name of initial) selected.add(name)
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
          && !sinceRead.some(step => /^browser_(navigate|open_tab|select_tab|close_tab|go_back|go_forward|click|click_text)$/.test(step.name))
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
      || active?.steps?.some(step => step.status === 'done' && /^browser_(click|click_text|select_tab|navigate|type)$/.test(step.name))) {
      selected.add('browser_finish')
    }
  }
  if (session?.browserId) {
    if (/悬停|鼠标移|hover/i.test(goal)) selected.add('browser_hover')
    if (/按键|按下|回车|快捷键|press|enter/i.test(goal)) selected.add('browser_press')
    if (/等待|等一|wait/i.test(goal)) selected.add('browser_wait')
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
    // Hiding a shortcut schema should not advertise its exact name in the
    // discovery prompt instead. An explicit load still uses the live catalog.
    if (selected.has(name) || (readingPage && name === 'browser_home_shortcuts')) continue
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
      : name === 'browser_find' && reviewingContent ? '仅查快照缺项或冲突。目标记录和所需字段已显示就直接回答，不重复查找。' : ''
    visible.push(hint
      ? { ...tool, function: { ...tool.function, description: hint + (tool.function.description || '') } }
      : tool)
  }
  if (!directory.size) return visible
  const lookupOnly = reviewingContent && clicksExcluded
  const pageMenu = [...directory].filter(group => pageGroups.has(group) && !(lookupOnly && group === '页面操作'))
  return [...visible, {
    type: 'function' as const,
    function: {
      name: LOAD_AGENT_TOOLS,
      description: reviewingContent
        ? (lookupOnly ? '已见操作控件均被用户排除。仅凭文字即可核对的记录请直接答复，不点击标题或条目。字段含义不明时引用匹配行的原文并说明不确定处。' : '')
          + '仅缺少必要的页面能力时按工具名或组名加载。' + pageMenu.join('、')
        : `names 填工具名或组名，已知参数可直接调用。可选 ${[...directory].join('、')}`,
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
