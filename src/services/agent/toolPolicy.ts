import { REGISTER_CREDENTIALS } from '../security/credentialCall'

// 同一条回复里的建目录、写题、核对结果有先后关系。没有写入时各读操作仍可并行。
const bankWrites = new Set([
  'save_questions', 'create_folder', 'rename_folder', 'move_folder', 'delete_folder', 'move_questions',
  'update_question', 'update_question_metrics', 'add_practice_note',
  // 出题可能写入生成题。切换学习科目和图谱修改会影响新题的关联目标。
  'present_quiz', 'link_questions_to_knowledge', 'attach_study_subject', 'detach_study_subject',
  'create_subject', 'rename_subject', 'delete_subject', 'merge_subjects', 'split_subject',
  'set_knowledge_graph', 'patch_knowledge_graph',
])
const changesQuestionBank = (name: string) => bankWrites.has(name)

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

function toolBatchLocks(names: string[]) {
  const registering = names.includes(REGISTER_CREDENTIALS)
  const installing = names.includes('install_website_repository')
  const bankWrite = names.some(changesQuestionBank)
  return (name: string) => {
    if (registering) return 'credential-registration'
    if (name === 'question_server' || name === 'get_question_server_config') return 'question-server'
    // Resolve the tool directory after the preceding navigation or installation.
    // Other local reads can still run while the repository is being downloaded.
    if (isBrowserSessionTool(name) || name === 'load_agent_tools'
      || (installing && repositorySkills.has(name))) return 'browser'
    if (name === 'write_agent_skill_file' || name === 'reset_agent_skill_file') return 'skill-write'
    if (bankWrite && (changesQuestionBank(name) || readsQuestionBank.has(name))) return 'question-bank'
    return ''
  }
}

type ToolRequest = { name: string; arguments: string }
type ToolCall = { function?: { name?: string; arguments?: string } }
const repeatReads = new Set(['get_file_info', 'list_folders'])

function signature(name: string, raw: string) {
  const args = String(raw || '').trim()
  try {
    const sorted = JSON.stringify(JSON.parse(args || '{}'), (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
    return name + ':' + sorted
  } catch { return name + ':' + args }
}

/** One cache per model turn, with a separate set of shared receipts
 * for each response. Dispatch still requires fresh validation and approval. */
export function createTurnToolPolicy() {
  const seen = new Set<string>()
  return {
    prepare<T extends ToolCall>(calls: T[]) {
      const writes = calls.some(call => changesQuestionBank(call.function?.name || ''))
      return calls.filter(({ function: fn }) => {
        if (!fn?.name) return false
        if (writes && fn.name === 'list_folders') return true
        return !repeatReads.has(fn.name) || !seen.has(signature(fn.name, fn.arguments || ''))
      }).sort((a, b) => Number(b.function?.name === REGISTER_CREDENTIALS) - Number(a.function?.name === REGISTER_CREDENTIALS))
    },
    batch(names: string[]) {
      const receipts = new Map<string, Promise<string>>()
      const writesBank = names.some(changesQuestionBank)
      return {
        lockFor: toolBatchLocks(names),
        async execute(call: ToolRequest, dispatch: () => Promise<string>) {
          // A read after a write needs fresh data. Never coalesce page
          // observations or operations whose effect may depend on the current tab.
          const read = repeatReads.has(call.name)
          const share = call.name === 'save_questions' || (read && !(writesBank && call.name === 'list_folders'))
          const key = share ? signature(call.name, call.arguments) : undefined
          const pending = (key && receipts.get(key)) || dispatch()
          if (key) receipts.set(key, pending)
          const raw = await pending
          if (read && raw.trim() && !/^\s*Error:/i.test(raw)) {
            let receipt
            try { receipt = JSON.parse(raw) } catch { /* A plain text read is valid. */ }
            if (!receipt?.error && !receipt?.denied && receipt?.ok !== false) seen.add(key || signature(call.name, call.arguments))
          }
          return raw
        },
        finish() {
          if (writesBank) {
            for (const key of seen) if (key.startsWith('list_folders:')) seen.delete(key)
          }
        },
      }
    },
  }
}
