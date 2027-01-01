import { databaseService, type AIResponse } from '../../app/database'
import { rememberListed, withPractice } from '../toolShared'

const PAGE_CHARS = 12000

// offset 为实际交付的题目数。某页文字过长时，下次从该页内部继续，避免直接 page + 1 漏题。
export function questionRange(args: { offset?: number; page?: number; page_size?: number }, defaultSize: number) {
  const pageSize = Math.min(40, Math.max(1, args.page_size || defaultSize))
  const offset = args.offset ?? (Math.max(1, args.page || 1) - 1) * pageSize
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('题目偏移量无效')
  return { page: Math.floor(offset / pageSize) + 1, pageSize, offset }
}

type QuestionPage = ReturnType<typeof questionRange> & {
  folderId?: number; folderName?: string; keyword?: string; includeSubfolders?: boolean
  total: number
}

export async function questionPage(sessionId: string, items: AIResponse[], meta: QuestionPage) {
  const decorated = items.length ? await withPractice(items) : []
  const header = { ...meta, keyword: meta.keyword?.slice(0, 300), folderName: meta.folderName?.slice(0, 300) }
  const questions: object[] = []
  const encode = () => {
    const count = questions.length
    const hasMore = meta.offset + count < meta.total
    return JSON.stringify({ ...header, count, hasMore, next_offset: hasMore ? meta.offset + count : null, questions })
  }
  let chars = encode().length
  for (const [index, summary] of decorated.entries()) {
    const source = items[index]
    const hasMoreText = summary.question !== source.question || summary.options !== (source.options || '') || summary.answer !== (source.answer || '')
    const row = hasMoreText ? { ...summary, textShortened: true } : summary
    const size = JSON.stringify(row).length + 1
    // 为计数、游标及 null 与数字的长度差预留空间。绝不切开已序列化的题目。
    if (chars + size + 32 > PAGE_CHARS) {
      if (!questions.length) {
        // 单题的知识点注释等也可能超限。保留题号和题目摘要，保证游标至少前进一道。
        questions.push({ id: row.id, question: row.question, answer: row.answer, options: row.options,
          folderId: row.folderId, textShortened: hasMoreText, metadataShortened: true })
      }
      break
    }
    questions.push(row)
    chars += size
  }
  rememberListed(sessionId, items.slice(0, questions.length))
  if (!questions.length && meta.offset < meta.total) return JSON.stringify({ error: '题目列表已变化，请从头重新读取。' })
  return encode()
}

/** 列表里的文本只作摘要。按 ID 分段取题干、选项和答案，不在摘要上猜测被省略的文字。 */
export async function questionText(id: number, offset = 0, folderId?: number) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('题目编号无效')
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('题目原文偏移量无效')
  const [row] = await databaseService.getQuestionsByIds([id])
  if (row && row.id !== id) throw new Error('返回的题目编号与查询不一致')
  if (!row || (folderId != null && (row.folder_id ?? 0) !== folderId)) {
    return JSON.stringify({ ok: true, found: false, question_id: id, folderId, count: 0, next_offset: null,
      message: '在指定范围内未找到这道题' })
  }
  const full = ['题干', row.question, '选项', row.options || '', '答案', row.answer || ''].join('\n')
  let text = full.slice(offset, offset + 8000)
  while (JSON.stringify(text).length > PAGE_CHARS - 256) text = text.slice(0, Math.floor(text.length / 2))
  const next = offset + text.length
  return JSON.stringify({ ok: true, found: true, id, folderId: row.folder_id, text, totalChars: full.length, offset, next_offset: next < full.length ? next : null })
}
