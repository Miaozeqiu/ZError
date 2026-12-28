import { databaseService, type StudyGraphNodeRow, type StudySubject } from '../app/database'
import { emitStudyGraphStream } from '../study/graphStream'
import { clampForgettingStage, forgettingStageLabel, retentionScore } from '../../utils/study/studyForgetting'
import { graphFromPayload, graphToMermaid } from '../../utils/study/studyGraph'

export const lastStudyFocus = new Map<number, { nodeName: string; nodeId?: number }>()

export const rememberStudyFocus = (subjectId: number, nodeName?: string, nodeId?: number) => {
  const name = String(nodeName || '').trim()
  if (!(Number.isFinite(subjectId) && subjectId > 0) || !name) return
  lastStudyFocus.set(subjectId, {
    nodeName: name,
    nodeId: Number(nodeId) > 0 ? Number(nodeId) : undefined,
  })
}

export const openStudyGraphPane = (subjectId: number, nodeName?: string, nodeId?: number) => {
  if (!Number.isFinite(subjectId) || subjectId <= 0) return
  rememberStudyFocus(subjectId, nodeName, nodeId)
  window.dispatchEvent(new CustomEvent('open-study-graph', {
    detail: {
      subjectId,
      expand: true,
      ...(String(nodeName || '').trim() ? { nodeName: String(nodeName).trim() } : {}),
      ...(Number(nodeId) > 0 ? { nodeId: Number(nodeId) } : {}),
    },
  }))
}

export const WRITE_GRAPH_HINT = '仅在用户要求绘制时，用 patch_knowledge_graph 按用户指定的材料、目录和粒度添加节点。没有原始目录时，说明采用的是建议结构。'

export const KEEP_GRAPH_HINT = '已有图谱。用户要求局部修改时用 patch_knowledge_graph，保留其他节点和进度。只有明确要求重画时才整图替换。'

export const notifyStudyGraph = (subjectId?: number) => {
  window.dispatchEvent(new CustomEvent('study-graph-updated', { detail: { subjectId } }))
}

export const publishGraph = (
  payload: Awaited<ReturnType<typeof databaseService.getStudyGraph>>,
  markDrawing?: () => void,
  streaming = true,
) => {
  markDrawing?.()
  emitStudyGraphStream({
    subjectId: payload.subject.id,
    mermaid: graphToMermaid(graphFromPayload(payload)),
    streaming,
  })
  notifyStudyGraph(payload.subject.id)
}

const validId = (id: unknown) =>
  (typeof id === 'number' || typeof id === 'string') && /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id))

/** IDs and full names must agree. Partial names are only useful for a lookup. */
export function matchSubject(subjects: StudySubject[], id: unknown, name: unknown, allowPartial = false) {
  if (name != null && typeof name !== 'string') return null
  const keyword = String(name ?? '').trim()
  if (id != null) {
    if (!validId(id)) return null
    return subjects.find(item => item.id === Number(id) && (!keyword || item.name === keyword)) ?? null
  }
  if (!keyword) return null
  const exact = subjects.filter(item => item.name === keyword)
  if (exact.length || !allowPartial) return exact.length === 1 ? exact[0] : null
  const matches = subjects.filter(item => item.name.includes(keyword))
  return matches.length === 1 ? matches[0] : null
}

export function matchGraphNode(nodes: StudyGraphNodeRow[], id: unknown, name: string) {
  const exact = (node: StudyGraphNodeRow) => node.name === name || node.node_key === name
  if (id != null) {
    if (!validId(id)) return null
    return nodes.find(node => node.id === Number(id) && (!name || exact(node))) ?? null
  }
  if (!name) return null
  const matches = nodes.filter(exact)
  if (matches.length) return matches.length === 1 ? matches[0] : null
  const partial = nodes.filter(node => node.name.includes(name))
  return partial.length === 1 ? partial[0] : null
}

export async function questionNode(subjectId: number | undefined, args: Record<string, unknown>) {
  const id = args.node_id
  const name = String(args.node_name || '').trim()
  if (id == null && !name) return null
  if (!subjectId) return validId(id) ? { id: Number(id), name } : null
  const { nodes } = await databaseService.getStudyGraph(subjectId)
  return matchGraphNode(nodes, id, name)
}

export async function resolveSubjectFromArgs(
  args: Record<string, unknown>,
  attachedId?: number,
  options: { allowPartial?: boolean; fallbackSingle?: boolean } = {},
) {
  const subjects = await databaseService.listStudySubjects()
  const id = args.subject_id ?? args.subjectId ?? args.id
  const name = args.subject_name ?? args.subjectName ?? args.name
  const explicit = id != null || name != null
  // Never retry a missing explicit or attached target against a different subject.
  if (explicit || attachedId != null) {
    const subject = matchSubject(subjects, explicit ? id : attachedId, name, options.allowPartial)
    return { subject, subjects, missing: !subject }
  }
  const subject = options.fallbackSingle !== false && subjects.length === 1 ? subjects[0] : null
  return { subject, subjects, missing: false }
}

export const summarizeSubjects = (subjects: Awaited<ReturnType<typeof databaseService.listStudySubjects>>) =>
  subjects.map((item) => ({
    id: item.id,
    name: item.name,
    description: item.description,
    node_count: item.node_count,
    progress: Math.round((item.progress || 0) * 100),
  }))

export const summarizeGraph = (payload: Awaited<ReturnType<typeof databaseService.getStudyGraph>>) => {
  const parentIds = new Set(
    payload.nodes.map((item) => item.parent_id).filter((id): id is number => id != null),
  )
  return {
    subject: payload.subject,
    node_count: payload.nodes.length,
    note: 'forgetting_stage 是 0–6 复习点。父节点熟练度由子节点汇总。',
    nodes: payload.nodes.map((item) => {
      const stage = clampForgettingStage(item.forgetting_stage)
      const retention = retentionScore(item)
      return {
        id: item.id,
        key: item.node_key,
        name: item.name,
        summary: String(item.summary || '').slice(0, 80),
        forgetting_stage: stage,
        stage_label: forgettingStageLabel(stage),
        retention: retention == null ? null : Math.round(retention * 100),
        last_reviewed_at: item.last_reviewed_at || null,
        parent_id: item.parent_id || null,
        leaf: !parentIds.has(item.id),
      }
    }),
  }
}

export const graphBuildMessage = (payload: Awaited<ReturnType<typeof databaseService.getStudyGraph>>) => {
  const roots = payload.nodes.filter(node => !node.parent_id).length
  return `图谱已更新，当前共 ${payload.nodes.length} 个节点，其中 ${roots} 个顶层节点。按用户指定的范围核对结果，无需为凑数量继续添加。`
}
