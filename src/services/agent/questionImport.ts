import type { ImportTemplateSource } from './importTemplateTypes'
import { parseQuestions, type ExtractedQuestion } from './import'
import { isNativeSecureStore, readSecureDocument, writeSecureDocument } from '../security/secureStore'

export function validateImportQuestions(raw: unknown, max = 5000): ExtractedQuestion[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > max) throw new Error(`questions 必须是包含 1–${max} 道题的数组`)
  const invalid: number[] = []
  raw.forEach((item, index) => {
    if (!item || typeof item.question !== 'string' || !item.question.trim() || typeof item.answer !== 'string'
      || (item.options != null && typeof item.options !== 'string')) invalid.push(index + 1)
  })
  if (invalid.length) throw new Error(`第 ${invalid.slice(0, 20).join('、')} 道题字段无效：question 必须是非空字符串，answer、options 必须是字符串；原文无答案时 answer 填空字符串。尚未写入任何题目。`)
  return parseQuestions(raw)
}

type ImportResult = {
  id: string
  sessionId: string
  questions: ExtractedQuestion[]
  total: number
  missingAnswers: number
  createdAt: number
  bytes: number
  sourceFileId?: string
  source?: ImportTemplateSource
  batchOriginals?: Set<ExtractedQuestion>
  templateHandled?: boolean
  folderId?: number
  subjectId?: number
  questionIds: number[]
  directKey?: string
  // Extra native batches share one user-visible result and one resume cursor.
  extraBatches?: string[]
  startedAt?: number
  running: boolean
  completed: boolean
}
const results = new Map<string, ImportResult>()
const MAX_BYTES = 16_000_000
const MAX_RECEIPTS = 128
const TTL_MS = 60 * 60_000

// 仅在开始入库后持久化。解析预览仍仅在内存中保留一小时。
const RECOVERY_MS = 7 * 24 * TTL_MS
const expired = (item: ImportResult, now: number) =>
  now - (item.startedAt ?? item.createdAt) > (item.folderId == null ? TTL_MS : RECOVERY_MS)
type StoredImport = Omit<ImportResult, 'batchOriginals'> & { originalIndices?: number[] }
let loaded: Promise<void> | undefined

export function restoreImportJournal() {
  if (loaded) return loaded
  loaded = readSecureDocument<StoredImport[]>('agent_imports').then(entries => {
    for (const { originalIndices, ...item } of entries || []) {
      if (results.has(item.id) || expired(item, Date.now())) continue
      const batchOriginals = originalIndices && new Set(originalIndices.map(i => item.questions[i]!))
      results.set(item.id, { ...item, running: false, batchOriginals })
    }
  }).catch(error => { loaded = undefined; throw error })
  return loaded
}

export async function saveImportJournal() {
  await restoreImportJournal()
  const entries: StoredImport[] = []
  for (const { batchOriginals, ...item } of results.values()) {
    if (item.folderId == null || expired(item, Date.now())) continue
    const originalIndices = batchOriginals && item.questions.flatMap((q, i) => batchOriginals.has(q) ? [i] : [])
    entries.push({ ...item, running: false, originalIndices })
  }
  await writeSecureDocument('agent_imports', entries)
}

export const clearQuestionImportResults = (sessionId: string) => {
  const remove = () => {
    let dirty = false
    for (const [id, item] of results) {
      if (item.sessionId !== sessionId) continue
      results.delete(id)
      if (item.folderId != null) dirty = true
    }
    return dirty
  }
  const dirty = remove()
  if (loaded || (typeof window !== 'undefined' && isNativeSecureStore())) {
    return restoreImportJournal().then(() => (remove() || dirty) ? saveImportJournal() : undefined)
  }
}

// 同一目标的跨轮重试复用批次。新目标允许有意再次导入相同原文。
export async function directImportKey(goal: string, questions: ExtractedQuestion[], folder: number, subject?: number, fileId?: string) {
  const source = JSON.stringify(fileId ? [goal, folder, subject, questions, fileId] : [goal, folder, subject, questions])
  if (!crypto.subtle) {
    // 浏览器预览没有加密存储。桌面端不能把整批题目当作摘要写进回执。
    if (typeof window !== 'undefined' && isNativeSecureStore()) throw new Error('暂时无法生成导入批次摘要，尚未写入题目')
    return source
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}
export function existingQuestionBatch(sessionId: string, key: string) {
  return [...results.values()].find(item => item.sessionId === sessionId && item.directKey === key && !expired(item, Date.now()))
}

// 完成后只保留幂等回执和可单独保存的算法。模板处理失败时仍允许用原引用重试。
export function compactQuestionImport(item: ImportResult) {
  if (item.completed || item.questionIds.length !== item.total || (item.source && !item.templateHandled)) return
  item.completed = true
  item.questions = []
  item.questionIds = []
  item.batchOriginals?.clear()
  item.bytes = (item.source?.code.length || 0) * 2
}

class ImportCapacityError extends Error {}

function reserveImportSlot(sessionId: string, bytes: number, batch: boolean) {
  const now = Date.now()
  const receipts: string[] = []
  let activeBytes = 0, receiptBytes = 0, active = 0, inSession = 0
  for (const [id, item] of results) {
    if (!item.running && expired(item, now)) {
      results.delete(id)
      continue
    }
    if (!item.running) compactQuestionImport(item)
    if (item.completed && !item.running) {
      receipts.push(id)
      receiptBytes += item.bytes
    } else {
      active++
      activeBytes += item.bytes
      // 脚本暂存满额时仍允许分批写入，两者共享全局条数和内存上限。
      if (item.sessionId === sessionId && Boolean(item.batchOriginals) === batch) inSession++
    }
  }
  // 仅回收最旧的已完成记录，不能挤掉正在保存或可续传的部分结果。
  if (active >= 32 || inSession >= 8) throw new ImportCapacityError('待导入结果过多，请先保存已有结果或清理该对话')
  if (activeBytes + bytes > MAX_BYTES) throw new ImportCapacityError('待导入结果过大，请先保存已有结果或分段处理')
  for (const id of receipts) {
    if (results.size - active <= MAX_RECEIPTS && activeBytes + receiptBytes + bytes <= MAX_BYTES) break
    receiptBytes -= results.get(id)!.bytes
    results.delete(id)
  }
}

function stageImport(sessionId: string, questions: ExtractedQuestion[], source?: ImportTemplateSource, batchOriginals?: Set<ExtractedQuestion>) {
  const bytes = (JSON.stringify(questions).length + (source?.code.length || 0)) * 2
  if (bytes > 4_000_000) throw new ImportCapacityError('解析结果过大，请分段处理')
  reserveImportSlot(sessionId, bytes, Boolean(batchOriginals))
  const staged: ImportResult = {
    id: crypto.randomUUID(), sessionId, questions, total: questions.length,
    missingAnswers: questions.filter(item => !item.answer).length, source, batchOriginals,
    createdAt: Date.now(), bytes, questionIds: [], running: false, completed: false,
  }
  results.set(staged.id, staged)
  return staged
}

const NATIVE_BATCH_SIZE = 5000

export function importRowAt(item: ImportResult, index: number) {
  const segment = Math.floor(index / NATIVE_BATCH_SIZE)
  const batch = segment === 0 ? item.id : item.extraBatches?.[segment - 1]
  if (!batch || index < 0 || index >= item.total) throw new Error('导入批次行号无效')
  return { batch, position: index % NATIVE_BATCH_SIZE }
}

// Only for complete, locally parsed numbered exports. Script and model output
// keep their existing limits. Persist segment IDs before the first SQLite write.
export function stageNumberedWord(sessionId: string, goal: string, fileId: string, questions: ExtractedQuestion[]) {
  const key = JSON.stringify(['numbered-word', goal, fileId])
  let staged = existingQuestionBatch(sessionId, key)
  if (!staged) {
    const validated = validateImportQuestions(questions, 20_000)
    try {
      staged = stageImport(sessionId, validated)
    } catch (error) {
      // Automatic previews are optional. Never block reading the attachment.
      if (error instanceof ImportCapacityError) return
      throw error
    }
    staged.directKey = key
    staged.extraBatches = Array.from({ length: Math.ceil(staged.total / NATIVE_BATCH_SIZE) - 1 }, () => crypto.randomUUID())
  }
  staged.sourceFileId = fileId
  return {
    result_id: staged.id, count: staged.total, missing_answers: staged.missingAnswers,
    total_saved: staged.completed ? staged.total : staged.questionIds.length,
    preview: questions.slice(0, 2).map(q => ({
      question: q.question.slice(0, 240), options: q.options?.slice(0, 360), answer: q.answer, question_type: q.question_type,
    })),
    fields: '题干、选项、原文答案及可确定的题型。保留图片链接，解析不写入答案。空答案不推断。',
  }
}

export function stageQuestionBatch(sessionId: string, questions: ExtractedQuestion[], material: string) {
  const compact = (text: string) => text.normalize('NFKC').replace(/\s+/g, '')
  const text = compact(material)
  // 只记录本轮材料中匹配的无答案原题，续传时不再使用新一轮的附件或工具结果推断。
  const originals = questions.filter(item => !item.answer && text.includes(compact(item.question)))
  return stageImport(sessionId, questions, undefined, new Set(originals))
}

export function stageQuestionImport(sessionId: string, raw: unknown, source?: ImportTemplateSource, fileId?: string) {
  const questions = validateImportQuestions(raw)
  const staged = stageImport(sessionId, questions, source)
  staged.sourceFileId = fileId
  return {
    result_id: staged.id, count: questions.length,
    missing_answers: staged.missingAnswers,
    preview: questions.slice(0, 2).map(item => ({ question: item.question.slice(0, 240), options: item.options?.slice(0, 360), answer: item.answer.slice(0, 120) })),
    saved: 0, template_saved: Boolean(source?.templateId), template_id: source?.templateId,
    next: source?.templateId
      ? '已使用保存过的模板完成解析，题目尚未写入；核对后用 save_questions(result_id, folder_id) 导入，不需要再保存模板。'
      : '这里只完成解析，题目和新模板均未保存。导入题目用 save_questions(result_id, folder_id)；仅用户明确要求保存算法时用 save_import_template(result_id)，无需重复导入。',
  }
}

export class ImportResultUnavailableError extends Error {}

export function questionImportResult(sessionId: string, id: string) {
  const item = results.get(id)
  if (!item || item.sessionId !== sessionId || (!item.running && expired(item, Date.now()))) {
    throw new ImportResultUnavailableError('解析结果不存在、已过期或不属于当前对话，请先核对已入库的题目再重新解析，避免重复导入')
  }
  return item
}
