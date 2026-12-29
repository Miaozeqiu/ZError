import { databaseService } from '../app/database'
import { parseOptions, parseQuizCards, quizKind, type QuizCard } from '../../utils/question/quizPractice'
import { associateQuestionsToKnowledge } from '../study/questionKnowledge'
import { normalizeType, type ExtractedQuestion } from './import'
import { listedQuestionsOf, parseQuestionIds } from './toolShared'
import { normalizeLocalSearchText } from '../../utils/question/localSearchText'

const isChoiceType = (type?: string) => {
  const text = String(type || '')
  return /单选|多选|判断|选择/.test(text) || !text
}

const practiceRank = (n?: number | null) => n === 1 ? -1 : (n || 0)

export const cardsFromQuestions = async (items: { id: number }[]) => {
  if (!items.length) return []
  const stored = await databaseService.getQuestionsByIds(items.map((item) => item.id))
  // 题库可能在列表展示后被编辑。按最新状态筛选，选择题全部失效时仍可使用其他题型。
  const usable = stored.filter(item => item.question?.trim() && item.answer?.trim() && !item.is_pending_correction)
  const choice = usable.filter(item => isChoiceType(item.question_type))
  return (choice.length ? choice : usable)
    .sort((a, b) => practiceRank(a.mastery) - practiceRank(b.mastery))
    .map((item) => ({
      uid: `q-${item.id}`,
      question_id: item.id,
      question: item.question,
      options: item.options || '',
      answer: item.answer || '',
      question_type: item.question_type || undefined,
      importance: item.importance,
      mastery: item.mastery,
      difficulty: item.difficulty,
    } satisfies QuizCard))
    .slice(0, 10)
}

export const hydrateQuizCards = async (cards: QuizCard[]) => {
  const next: QuizCard[] = []
  for (const card of cards) {
    if (card.question_id && card.answer) {
      next.push(card)
      continue
    }
    const comparable = (text: string) => /(?:https?:\/\/|data:image\/|\[图片)/.test(text) ? text : normalizeLocalSearchText(text)
    const keyword = comparable(card.question)
    if (!keyword) {
      if (card.options) next.push(card)
      continue
    }
    try {
      const found = await databaseService.searchQuestionsByTitle(card.question)
      const normalizeOptions = (options?: string) =>
        parseOptions(options).map(option => comparable(option.text))
      const expectedOptions = JSON.stringify(normalizeOptions(card.options))
      const matches = found.filter(item =>
        !item.is_pending_correction && item.answer?.trim()
        && comparable(item.question) === keyword
        && quizKind(item.question_type, item.options) === quizKind(card.question_type, card.options)
        && JSON.stringify(normalizeOptions(item.options)) === expectedOptions,
      )
      const answers = new Set(matches.map(item => normalizeLocalSearchText(item.answer || '')))
      const match = answers.size === 1 ? matches[0] : undefined
      if (match) {
        next.push({
          ...card,
          uid: `q-${match.id}`,
          question_id: match.id,
          question: match.question,
          options: match.options || card.options,
          answer: match.answer || card.answer,
          question_type: match.question_type || card.question_type,
          importance: match.importance,
          mastery: match.mastery,
          difficulty: match.difficulty,
        })
        continue
      }
    } catch {
      // keep local card
    }
    if (card.question && card.options) next.push(card)
  }
  return next
}

export const pickPracticeCards = async (sessionId: string, count = 5, folderId?: number) => {
  // 指定范围时重新查库，避免最近浏览的题目（包括已移动的题目）串入本次练习。
  const listed = folderId == null ? listedQuestionsOf(sessionId) : []
  if (listed.length) return (await cardsFromQuestions(listed)).slice(0, count)
  const result = await databaseService.getPaginatedQuestions({
    folderId: folderId ?? 0, page: 1, pageSize: 100, practiceOnly: true,
  })
  return result.items.filter(item => item.answer?.trim() && item.question?.trim() && !item.is_pending_correction)
    .sort((a, b) => practiceRank(a.mastery) - practiceRank(b.mastery)).slice(0, count)
    .map(item => ({
      uid: `q-${item.id}`, question_id: item.id, question: item.question, answer: item.answer!,
      options: item.options || '', question_type: item.question_type || undefined,
      importance: item.importance, mastery: item.mastery, difficulty: item.difficulty,
    }))
}

export async function resolveQuizCards(raw: unknown, folderId?: number) {
  const drafted = parseQuizCards(raw)
  const ids = [...new Set([...drafted.flatMap(card => card.question_id ? [card.question_id] : []), ...parseQuestionIds(raw)])]
  const stored = ids.length ? await databaseService.getQuestionsByIds(ids) : []
  const byId = new Map(stored.map(item => [item.id, item]))
  const missing = ids.filter(id => !byId.has(id))
  if (missing.length) return { cards: [], error: `找不到题号 ${missing.join('、')}，请重新核对题目。` }
  if (folderId != null) {
    for (const folder of new Set(stored.map(item => item.folder_id))) {
      if (folder === folderId) continue
      if (folderId === 0 || !(await databaseService.getFolderPath(folder)).some(parent => parent.id === folderId)) {
        return { cards: [], error: `题号 ${stored.filter(row => row.folder_id === folder).map(row => row.id).join('、')} 不在指定文件夹范围内。` }
      }
    }
  }
  const cards: QuizCard[] = []
  const skipped: {question_id: number; reason: string}[] = []
  const used = new Set<number>()
  const addStored = (id: number, draft?: QuizCard) => {
    if (used.has(id)) return
    used.add(id)
    const row = byId.get(id)!
    if (!row.question?.trim() || !row.answer?.trim() || row.is_pending_correction || cards.length >= 10) {
      skipped.push({ question_id: id, reason: !row.question?.trim() ? '缺少题干' : !row.answer?.trim() ? '缺少答案' : row.is_pending_correction ? '待校对' : '超过单次练习上限' })
      return
    }
    // 模型可补充知识点。题库题的判分依据和掌握度只认数据库。
    cards.push({
      ...draft, uid: `q-${id}`, question_id: id,
      question: row.question, options: row.options || '', answer: row.answer,
      question_type: row.question_type || undefined,
      importance: row.importance, mastery: row.mastery, difficulty: row.difficulty,
    })
  }
  for (const item of drafted) {
    if (item.question_id) addStored(item.question_id, item)
    else if (item.question && item.answer) cards.push(item)
  }
  ids.forEach(id => addStored(id))
  return { cards, skipped }
}

export const saveQuestions = async (items: ExtractedQuestion[], folderId: number, subjectId?: number, control?: {
  signal?: AbortSignal
  importRow?: (index: number) => { batch: string; position: number }
  documentChunks?: boolean
  fromDocument?: (item: ExtractedQuestion) => boolean
  onSaved?: (id: number) => void
}) => {
  let error: string | undefined
  let warning: string | undefined
  const created: { id: number; item: ExtractedQuestion }[] = []
  const fields = (item: ExtractedQuestion) => ({
    content: item.question, options: item.options || '', answer: item.answer,
    question_type: normalizeType(item.question_type),
    importance: item.importance, mastery: item.mastery, difficulty: item.difficulty,
  })
  while (created.length < items.length) {
    try {
      control?.signal?.throwIfAborted()
      const offset = created.length
      const importRow = control?.importRow
      if (control?.documentChunks && importRow) {
        const chunk = items.slice(offset, offset + 100)
        const ids = await databaseService.addDocumentQuestions(folderId,
          chunk.map((item, i) => ({ ...fields(item), importRow: importRow(offset + i) })))
        if (ids.length !== chunk.length) throw new Error('题目写入回执不完整，请用原批次续传')
        ids.forEach((id, i) => {
          created.push({ id, item: chunk[i]! })
          control.onSaved?.(id)
        })
        continue
      }
      const item = items[offset]!
      const question = await databaseService.addQuestion({
        ...fields(item),
        ...(importRow ? { importRow: importRow(offset) } : {}),
        folderId,
        // 原文允许无答案，生成题继续使用原生层的 AI 空答案校验。
        isAi: control?.fromDocument?.(item) ? 0 : 1,
      })
      created.push({ id: question.id, item })
      // 写入成功立即记下 Id，即使后续取消或图谱关联失败，也不能重复插入。
      control?.onSaved?.(question.id)
    } catch (cause) {
      if (!control) throw cause
      error = control?.signal?.aborted ? '导入已停止' : (cause instanceof Error ? cause.message : String(cause))
      break
    }
  }
  const association = created.length
    ? await associateQuestionsToKnowledge(
      created.map(({ id, item }) => ({
        questionId: id,
        question: item.question,
        knowledge_point: item.knowledge_point,
        node_name: item.node_name,
        node_id: item.node_id,
        parent_name: item.parent_name,
        subject_id: item.subject_id,
      })),
      { subjectId, createMissing: true },
    ).catch(cause => {
      if (!control) throw cause
      warning = `题目已经保存，知识点关联失败：${cause instanceof Error ? cause.message : String(cause)}`
      return { linked: 0, created: 0, skipped: created.length, links: [] }
    })
    : { linked: 0, created: 0, skipped: created.length, links: [] }
  if (created.length) {
    window.dispatchEvent(new CustomEvent('questions-imported', { detail: { folderId } }))
    if (association.created || association.linked) {
      window.dispatchEvent(new CustomEvent('study-graph-updated', { detail: { subjectId } }))
    }
  }
  return {
    saved: created.length,
    remaining: items.length - created.length,
    error, warning,
    questionIds: created.map((item) => item.id),
    association,
  }
}
