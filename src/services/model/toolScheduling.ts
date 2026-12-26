// 同一条回复里的建目录、写题、核对结果有先后关系。没有写入时各读操作仍可并行。
const bankWrites = new Set([
  'save_questions', 'create_folder', 'rename_folder', 'move_folder', 'delete_folder', 'move_questions',
  'update_question_metrics', 'add_practice_note',
  // 出题可能写入生成题。切换学习科目和图谱修改会影响新题的关联目标。
  'present_quiz', 'link_questions_to_knowledge', 'attach_study_subject', 'detach_study_subject',
  'create_subject', 'rename_subject', 'delete_subject', 'merge_subjects', 'split_subject',
  'set_knowledge_graph', 'patch_knowledge_graph',
])
export const changesQuestionBank = (name: string) => bankWrites.has(name)

const readsQuestionBank = new Set([
  'list_folders', 'get_folder_info', 'list_questions', 'search_questions',
  'list_recent_wrong_questions', 'get_practice_history', 'list_knowledge_questions',
  'list_subjects', 'get_subject', 'get_knowledge_graph',
])

// Both site management tools take the active tab as their default target.
export const isBrowserSessionTool = (name: string) =>
  name.startsWith('browser_') || name === 'install_website_repository' || name === 'set_website_icon'

const repositorySkills = new Set(['list_agent_skills', 'read_agent_skill', 'read_agent_skill_file',
  'write_agent_skill_file', 'reset_agent_skill_file'])

export function toolBatchLocks(names: string[]) {
  const registering = names.includes('protect_credentials')
  const installing = names.includes('install_website_repository')
  const bankWrite = names.some(changesQuestionBank)
  return (name: string) => {
    if (registering) return 'credential-registration'
    // Resolve the tool directory after the preceding navigation or installation.
    // Other local reads can still run while the repository is being downloaded.
    if (isBrowserSessionTool(name) || name === 'load_agent_tools'
      || (installing && repositorySkills.has(name))) return 'browser'
    if (name === 'write_agent_skill_file' || name === 'reset_agent_skill_file') return 'skill-write'
    if (bankWrite && (changesQuestionBank(name) || readsQuestionBank.has(name))) return 'question-bank'
    return ''
  }
}

/** 步骤、回执和归档按宿主 ID 索引。模型可能每轮都从 call_0 开始编号。 */
export function createToolStepIds(independent: boolean, history: { tool_call_id?: string }[] = []) {
  const latest = new Map<string, string>()
  const protocol = new Map<string, string>()
  const reserved = new Set(history.map(item => item.tool_call_id).filter(Boolean))
  return {
    allocate(value: unknown) {
      const original = String(value || '')
      const id = independent || !original || latest.has(original) || reserved.has(original) ? 'tool_' + crypto.randomUUID() : original
      if (original) {
        const previous = latest.get(original)
        if (previous) protocol.delete(previous)
        latest.set(original, id)
        if (independent && !reserved.has(original)) protocol.set(id, original)
      }
      return id
    },
    // 仅出站副本恢复最近一次的协议编号。旧轮使用独立 ID，避免在同一请求中生成重复的配对。
    forProvider(message: any) {
      if (protocol.size === 0) return message
      if (message.role === 'tool' && protocol.has(message.tool_call_id)) {
        return { ...message, tool_call_id: protocol.get(message.tool_call_id) }
      }
      if (message.role === 'assistant' && message.tool_calls?.length) {
        return { ...message, tool_calls: message.tool_calls.map((call: any) =>
          protocol.has(call.id) ? { ...call, id: protocol.get(call.id) } : call) }
      }
      return message
    },
  }
}
