import { databaseService, type QuestionKnowledgeLink, type StudyGraphNodeRow, type StudyGraphPayload } from '../app/database'

export interface QuestionKnowledgeHint {
  questionId: number
  question?: string
  node_id?: number
  node_name?: string
  knowledge_point?: string
  parent_name?: string
  subject_id?: number
}

export interface AssociateKnowledgeResult {
  linked: number
  created: number
  skipped: number
  links: QuestionKnowledgeLink[]
}

const PENDING_BUCKET = '待整理'

const clipName = (text: string, max = 18) => {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/[？?。.!！]+$/g, '')
    .trim()
  if (!clean) return '未命名知识点'
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

const compact = (value: string) => value.replace(/\s+/g, '').toLowerCase()

const matchesName = (node: StudyGraphNodeRow, name: string) => node.name === name || node.node_key === name

// Keep ambiguity distinct from absence. Only absence can authorize creation.
const matchingNodes = (nodes: StudyGraphNodeRow[], name: string) => {
  if (!name) return []
  const exact = nodes.filter(node => matchesName(node, name))
  if (exact.length) return exact
  const needle = compact(name)
  const normalized = nodes.filter(node => compact(node.name) === needle)
  if (normalized.length) return normalized
  return nodes.filter(node => compact(node.name).includes(needle))
}

const hintName = (item: QuestionKnowledgeHint) =>
  String(item.node_name || item.knowledge_point || '').trim()

const loadGraph = async (
  cache: Map<number, StudyGraphPayload>,
  subjectId: number,
) => {
  const cached = cache.get(subjectId)
  if (cached) return cached
  const payload = await databaseService.getStudyGraph(subjectId)
  cache.set(subjectId, payload)
  return payload
}

const findSubjectForNode = async (
  cache: Map<number, StudyGraphPayload>,
  nodeId: number,
) => {
  const subjects = await databaseService.listStudySubjects()
  for (const subject of subjects) {
    const graph = await loadGraph(cache, subject.id)
    if (graph.nodes.some((item) => item.id === nodeId)) return subject.id
  }
  return 0
}

const matchSubjectFromText = async (text: string) => {
  const raw = String(text || '').trim()
  if (!raw) return 0
  const subjects = await databaseService.listStudySubjects()
  const ranked = subjects
    .filter((item) => item.name && item.name.length >= 2 && raw.includes(item.name))
    .sort((a, b) => b.name.length - a.name.length)
  return ranked[0]?.id || 0
}

const ensurePendingBucket = async (
  cache: Map<number, StudyGraphPayload>,
  subjectId: number,
) => {
  const graph = await loadGraph(cache, subjectId)
  const buckets = (nodes: StudyGraphNodeRow[]) => nodes.filter(item => item.name === PENDING_BUCKET && !item.parent_id)
  const existing = buckets(graph.nodes)
  if (existing.length) return existing.length === 1 ? existing[0] : null
  const next = await databaseService.patchStudyGraph(subjectId, {
    add: [{ name: PENDING_BUCKET, summary: '导入或出题时尚未归入章节的知识点' }],
  })
  cache.set(subjectId, next)
  const created = buckets(next.nodes)
  return created.length === 1 ? created[0] : null
}

const createKnowledgeNode = async (
  cache: Map<number, StudyGraphPayload>,
  subjectId: number,
  name: string,
  parent: StudyGraphNodeRow,
) => {
  const next = await databaseService.patchStudyGraph(subjectId, {
    add: [{
      name,
      parent_key: parent.node_key,
    }],
  })
  cache.set(subjectId, next)
  const created = next.nodes.filter(item => item.name === name && item.parent_id === parent.id)
  return created.length === 1 ? created[0] : null
}

export const associateQuestionsToKnowledge = async (
  items: QuestionKnowledgeHint[],
  options?: {
    subjectId?: number
    hintText?: string
    createMissing?: boolean
  },
): Promise<AssociateKnowledgeResult> => {
  const createMissing = options?.createMissing !== false
  const cache = new Map<number, StudyGraphPayload>()
  const fallbackSubject = Number(options?.subjectId) > 0
    ? Number(options?.subjectId)
    : await matchSubjectFromText(options?.hintText || '')
  let linked = 0
  let created = 0
  let skipped = 0
  const seen = new Set<string>()

  for (const item of items) {
    if (!(item.questionId > 0)) {
      skipped += 1
      continue
    }
    let node: StudyGraphNodeRow | null = null
    let subjectId = Number(item.subject_id) > 0 ? Number(item.subject_id) : fallbackSubject
    const parentName = item.parent_name?.trim()
    if (item.node_id != null) {
      // An explicit ID is never a request to generate a replacement node.
      if (!subjectId) subjectId = await findSubjectForNode(cache, Number(item.node_id))
      if (subjectId) {
        const { nodes } = await loadGraph(cache, subjectId)
        const name = item.node_name?.trim()
        node = nodes.find(row => row.id === Number(item.node_id) && (!name || matchesName(row, name))
          && (!parentName || nodes.some(parent => parent.id === row.parent_id && matchesName(parent, parentName)))) || null
      }
    } else if (subjectId) {
      const { nodes } = await loadGraph(cache, subjectId)
      const parents = matchingNodes(nodes, parentName || '')
      if (parentName && parents.length !== 1) {
        skipped += 1
        continue
      }
      const parent = parents[0]
      const name = hintName(item)
      const candidates = matchingNodes(parent ? nodes.filter(row => row.parent_id === parent.id) : nodes, name)
      if (candidates.length === 1) node = candidates[0]
      if (!candidates.length && createMissing) {
        const target = parent || await ensurePendingBucket(cache, subjectId)
        if (target && (parent || name)) {
          node = await createKnowledgeNode(cache, subjectId, name || clipName(item.question || ''), target)
          if (node) created += 1
        } else node = target
      }
    }

    if (!node) {
      skipped += 1
      continue
    }
    const key = `${item.questionId}:${node.id}`
    if (seen.has(key)) continue
    seen.add(key)
    await databaseService.linkQuestionsToNode([item.questionId], node.id)
    linked += 1
  }

  const questionIds = [...new Set(items.map((item) => item.questionId).filter((id) => id > 0))]
  const links = questionIds.length ? await databaseService.listQuestionKnowledge(questionIds) : []
  return { linked, created, skipped, links }
}

export const openKnowledgeInStudy = (link: Pick<QuestionKnowledgeLink, 'subject_id' | 'node_name' | 'node_id'>) => {
  window.dispatchEvent(new CustomEvent('navigate-tab', { detail: 'study' }))
  window.dispatchEvent(new CustomEvent('open-study-graph', {
    detail: { subjectId: link.subject_id, nodeName: link.node_name, nodeId: link.node_id },
  }))
}

export const notifyQuestionKnowledgeUpdated = (detail?: { subjectId?: number; nodeId?: number; questionId?: number }) => {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('question-knowledge-updated', { detail }))
}
