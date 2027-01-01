import type { ImportTaskStep } from '../../services/app/importTasks'
import { canonicalSkillToolName } from '../../services/agent/skillToolNames'

// 只概括已发生的操作。不要把调用参数、网址、题目内容或模型输出拼到折叠行里。
const topics = new Map<string, string>([
  ['get_practice_history', '练习记录'],
  ['list_recent_wrong_questions', '错题'],
  ['list_questions', '题库'],
  ['search_questions', '题库'],
  ['list_knowledge_questions', '相关题目'],
  ['get_knowledge_graph', '知识图谱'],
  ['get_file_info', '文件'],
  ['read_range', '文件'],
  ['list_campus_courses', '校园课程'],
  ['list_campus_papers', '校园试卷'],
  ['list_campus_questions', '校园题库'],
  ['search_campus_questions', '校园题库'],
  ['read_conversation_history', '对话记录'],
  ['search_conversation_history', '对话记录'],
])

const actions = new Map<string, string>([
  ['generate_image', '生成了图片'],
  ['run_file_script', '解析了文件'],
  ['create_folder', '创建了文件夹'],
  ['rename_folder', '重命名了文件夹'],
  ['move_folder', '移动了文件夹'],
  ['delete_folder', '删除了文件夹'],
  ['save_questions', '写入了题目'],
  ['update_question', '修改了本地题目'],
  ['question_server', '核对了本机题库服务'],
  ['get_question_server_config', '查看了本机题库配置'],
  ['move_questions', '移动了题目'],
  ['add_practice_note', '添加了练习备注'],
  ['update_question_metrics', '更新了题目指标'],
  ['set_knowledge_graph', '绘制了知识图谱'],
  ['patch_knowledge_graph', '更新了知识图谱'],
])

export function activeToolLabel(step: ImportTaskStep) {
  const name = canonicalSkillToolName(step.name)
  if (name === 'load_agent_tools') return '正在准备'
  if (name === 'read_agent_skill' || name === 'read_agent_skill_file') return '正在查阅操作指引'
  if (name === 'web_search') return '正在搜索网页'
  if (step.label && step.label !== step.name && !/https?:\/\//i.test(step.label)) return step.label
  if (name === 'browser_get_page' || name === 'browser_get_state') return '正在查看网页'
  return name.startsWith('browser_') ? '正在操作网页' : '正在处理'
}

export function activitySummary(group: { entries: { step: ImportTaskStep }[]; failed: number }) {
  if (group.failed === group.entries.length) return '操作失败'
  const viewed = new Set<string>()
  const changed = new Set<string>()
  let searched = false, browsed = false
  let fallback = '操作详情'
  for (const { step } of group.entries) {
    if (step.status !== 'done') continue
    const name = canonicalSkillToolName(step.name)
    const receipt = step.receipt
    if (receipt?.denied || receipt?.ok === false || receipt?.result?.ok === false
      || receipt?.noProgress || receipt?.result?.noProgress || receipt?.pageLoadTimedOut || receipt?.result?.pageLoadTimedOut) continue
    if (name === 'save_questions' && !(receipt?.complete && receipt.total_saved
      && receipt.total_saved === receipt.total && receipt.remaining === 0)) continue
    if (name === 'update_question' && receipt?.updated === 0) {
      viewed.add('本地题目')
      continue
    }
    const topic = topics.get(name)
    const action = actions.get(name)
    if (topic) viewed.add(topic)
    else if (action) {
      changed.delete(action)
      changed.add(action)
    } else if (name === 'web_search') searched = true
    else if (name === 'browser_get_page' || name === 'browser_get_state' || name === 'browser_navigate'
      || name === 'browser_snapshot' || name === 'browser_package_read') browsed = true
    else if (name === 'list_folders' || name === 'get_folder_info') fallback = '查看了文件夹'
    else if (name === 'list_subjects' || name === 'get_subject') fallback = '查看了学习科目'
    else if (name === 'read_agent_skill' || name === 'read_agent_skill_file') fallback = '查阅了操作指引'
    else if (name.startsWith('browser_site_')) fallback = '网页操作'
  }
  // 重复读写折叠为同一件事，保留最近的变更，避免让准备步骤盖过实际工作。
  if (changed.size) return [...changed].slice(-2).join('，')
  if (viewed.size) return '查看了' + [...viewed].slice(0, 2).join('和')
  if (searched) return browsed ? '搜索并浏览了网页' : '搜索了网页'
  if (browsed) return '浏览了网页'
  return fallback
}
