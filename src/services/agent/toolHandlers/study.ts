import { databaseService, type StudyGraphNodePatch } from '../../app/database'
import { requestAgentApproval } from '../agentApproval'
import { finalizeStudySessionSummary } from '../../study/timelineSummary'
import { associateQuestionsToKnowledge } from '../../study/questionKnowledge'
import { collectGraphNodes, parseGraphEdgeInputs, parseGraphNodeInputs } from '../../../utils/study/studyGraph'
import {
  KEEP_GRAPH_HINT,
  WRITE_GRAPH_HINT,
  graphBuildMessage,
  matchGraphNode,
  matchSubject,
  notifyStudyGraph,
  openStudyGraphPane,
  publishGraph,
  questionNode,
  resolveSubjectFromArgs,
  summarizeGraph,
  summarizeSubjects,
} from '../studyHelpers'
import type { ChatToolHandler } from '../toolContext'
import { clipToolResult, parseQuestionIds, rememberListed, resolveFolder, withPractice } from '../toolShared'

const missingSubject = JSON.stringify({ error: '未匹配到唯一科目，请用 list_subjects 核对 subject_id 和完整名称。' })
const missingNode = JSON.stringify({ error: '未匹配到唯一知识点，请核对科目与节点 ID 或名称。' })

export const studyToolHandlers: Record<string, ChatToolHandler> = {
  list_subjects: async () => {
    const subjects = await databaseService.listStudySubjects()
    return JSON.stringify({
      count: subjects.length,
      subjects: summarizeSubjects(subjects),
      message: subjects.length
        ? '查看某一科请用 get_subject，展开思维导图请用 open_knowledge_graph。'
        : '还没有学习科目。',
    })
  },

  get_subject: async ({ args, ctx }) => {
    const { subject, subjects } = await resolveSubjectFromArgs(args, ctx.studySubjectId(), { allowPartial: true })
    if (!subject) {
      return JSON.stringify({
        error: '找不到该科目',
        subjects: summarizeSubjects(subjects),
        message: subjects.length ? '请核对上面的 subject_id 和完整名称。' : '还没有学习科目。',
      })
    }
    const payload = await databaseService.getStudyGraph(subject.id)
    openStudyGraphPane(subject.id)
    return JSON.stringify({
      ...summarizeSubjects([subject])[0],
      description: subject.description,
      node_count: payload.nodes.length,
      chapters: payload.nodes
        .filter((item) => !item.parent_id)
        .map((item) => item.name)
        .slice(0, 16),
      message: payload.nodes.length
        ? `已打开「${subject.name}」的思维导图。`
        : `已打开「${subject.name}」，图谱暂无节点。`,
    })
  },

  open_knowledge_graph: async ({ args, ctx }) => {
    const { subject, subjects } = await resolveSubjectFromArgs(args, ctx.studySubjectId(), { allowPartial: true })
    if (!subject) {
      return JSON.stringify({
        error: '找不到要展开的科目',
        subjects: summarizeSubjects(subjects),
        message: subjects.length ? '请指定 subject_id，或先挂上学习状态。' : '还没有学习科目。',
      })
    }
    const payload = await databaseService.getStudyGraph(subject.id)
    openStudyGraphPane(subject.id)
    return JSON.stringify({
      opened: true,
      subject: summarizeSubjects([subject])[0],
      node_count: payload.nodes.length,
      message: payload.nodes.length
        ? `已展开「${subject.name}」的思维导图。`
        : `已展开「${subject.name}」，图谱暂无节点。`,
    })
  },

  create_subject: async ({ args, ctx }) => {
    const name = String(args.name || '').trim()
    if (!name) return JSON.stringify({ error: '科目名称不能为空' })
    const subject = await databaseService.createStudySubject(name, String(args.description || ''))
    notifyStudyGraph(subject.id)
    if (!ctx.studySubjectId()) {
      ctx.setStudySubject(subject.id)
    }
    openStudyGraphPane(subject.id)
    return JSON.stringify({
      ...subject,
      attached: Boolean(ctx.studySubjectId() === subject.id),
      message: `已创建科目「${subject.name}」，subject_id=${subject.id}，并展开了思维导图。${WRITE_GRAPH_HINT}`,
    })
  },

  attach_study_subject: async ({ args, ctx }) => {
    const { subject } = await resolveSubjectFromArgs(args)
    if (!subject) return missingSubject
    ctx.setStudySubject(subject.id)
    return JSON.stringify({
      attached: true,
      id: subject.id,
      name: subject.name,
      progress: Math.round((subject.progress || 0) * 100),
      node_count: subject.node_count,
      message: `已把「${subject.name}」挂到当前对话，右上角会显示正在学习。`,
    })
  },

  detach_study_subject: async ({ ctx }) => {
    const currentId = ctx.studySubjectId()
    const subjects = currentId ? await databaseService.listStudySubjects().catch(() => []) : []
    const current = subjects.find((item) => item.id === currentId)
    if (currentId && current) {
      finalizeStudySessionSummary({ subjectId: currentId, subjectName: current.name })
    }
    ctx.setStudySubject(null)
    return JSON.stringify({
      attached: false,
      name: current?.name,
      message: current ? `已撤下「${current.name}」的学习状态。` : '当前对话没有学习状态。',
    })
  },

  rename_subject: async ({ args }) => {
    const { subject } = await resolveSubjectFromArgs(args, undefined, { fallbackSingle: false })
    if (!subject) return missingSubject
    const updated = await databaseService.renameStudySubject(
      subject.id,
      args.new_name == null ? undefined : String(args.new_name),
      args.description == null ? undefined : String(args.description),
    )
    notifyStudyGraph(updated.id)
    return JSON.stringify(updated)
  },

  delete_subject: async ({ args, call, ctx }) => {
    const name = String(args.subject_name ?? '').trim()
    const id = args.subject_id
    const subjects = await databaseService.listStudySubjects()
    const matches = subjects.filter(item => (id == null || id === item.id) && (!name || name === item.name))
    if ((!name && id == null) || matches.length !== 1) {
      return JSON.stringify({ ok: false, error: '请先 list_subjects 核对科目 ID 和准确名称，未执行删除' })
    }
    const subject = matches[0]!
    if (!call.id || ctx.cliDeleteCallId !== call.id) {
      const allowed = await requestAgentApproval({
        sessionId: ctx.parentSessionId || ctx.sessionId, signal: ctx.abort, kind: 'delete_subject',
        title: '删除学习科目「' + subject.name + '」？',
        detail: '科目 ID ' + subject.id + '，将删除图谱中的 ' + subject.node_count + ' 个知识点、关联关系和学习记录。此操作无法撤销。',
      })
      if (!allowed) return JSON.stringify({ ok: false, denied: true, error: '用户拒绝删除科目' })
    }
    ctx.abort.throwIfAborted()
    await databaseService.deleteStudySubject(subject.id, subject)
    notifyStudyGraph(subject.id)
    return JSON.stringify({ deleted: true, id: subject.id, name: subject.name })
  },

  get_knowledge_graph: async ({ args, ctx }) => {
    try {
      const { subject, subjects } = await resolveSubjectFromArgs(args, ctx.studySubjectId(), { allowPartial: true })
      if (!subject) {
        return JSON.stringify({
          found: false,
          subjects: summarizeSubjects(subjects),
          message: subjects.length
            ? '未匹配到唯一科目。请从列表核对 subject_id 和完整名称。'
            : '还没有学习科目。',
        })
      }
      const payload = await databaseService.getStudyGraph(subject.id)
      return JSON.stringify({
        ...summarizeGraph(payload),
        message: payload.nodes.length
          ? KEEP_GRAPH_HINT
          : `图谱暂无节点。${WRITE_GRAPH_HINT}`,
      })
    } catch (error) {
      return JSON.stringify({
        found: false,
        error: `查看图谱失败，${error instanceof Error ? error.message : String(error)}`,
      })
    }
  },

  set_knowledge_graph: async ({ call, args, ctx }) => {
    try {
      const { subject, subjects } = await resolveSubjectFromArgs(args, ctx.studySubjectId())
      if (!subject) {
        return JSON.stringify({
          error: '未匹配到唯一科目，未替换图谱。请核对 subject_id 和完整名称。',
          subjects: summarizeSubjects(subjects),
        })
      }
      const nodes = collectGraphNodes(args, call.arguments)
      if (!nodes.length) {
        return JSON.stringify({ error: '没有解析到知识点，请核对 nodes 或 outline。' })
      }
      const existing = await databaseService.getStudyGraph(subject.id)
      const replace = args.replace === true || args.replace === 'true'
      if (existing.nodes.length && !replace) {
        return JSON.stringify({
          error: `「${subject.name}」已有 ${existing.nodes.length} 个节点。${KEEP_GRAPH_HINT}`,
        })
      }
      if (existing.nodes.length >= 8 && nodes.length < Math.min(8, Math.ceil(existing.nodes.length / 3))) {
        return JSON.stringify({
          error: `这次只解析到 ${nodes.length} 个节点，少于已有图谱，没有覆盖。请改用 patch_knowledge_graph 分批添加。`,
        })
      }
      const payload = await databaseService.setStudyGraph(
        subject.id,
        nodes,
        parseGraphEdgeInputs(args.edges),
      )
      publishGraph(payload, ctx.markDrawingGraph, true)
      return JSON.stringify({
        ...summarizeGraph(payload),
        message: graphBuildMessage(payload),
      })
    } catch (error) {
      return JSON.stringify({
        error: `写入未确认，请先核对现有图谱。原因是 ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  },

  focus_knowledge_graph: async ({ args, ctx }) => {
    const nodeName = String(args.node_name ?? args.name ?? args.node ?? '').trim()
    const nodeId = args.node_id ?? args.id
    if (!nodeName && nodeId == null) {
      return JSON.stringify({ error: '请提供 node_name，用图谱里的章名或节名' })
    }
    // name/id here are node aliases, not a subject reference.
    const { subject } = await resolveSubjectFromArgs({
      subject_id: args.subject_id ?? args.subjectId, subject_name: args.subject_name ?? args.subjectName,
    }, ctx.studySubjectId(), { allowPartial: true })
    if (!subject) return missingSubject
    const payload = await databaseService.getStudyGraph(subject.id)
    if (!payload.nodes.length) {
      return JSON.stringify({ error: '这个科目还没有图谱', subject: payload.subject })
    }
    const matched = matchGraphNode(payload.nodes, nodeId, nodeName)
    if (!matched) {
      return JSON.stringify({
        error: `图谱里未匹配到唯一的「${nodeName || nodeId}」`,
        candidates: payload.nodes.slice(0, 20).map(({ id, name }) => ({ id, name })),
      })
    }
    openStudyGraphPane(subject.id, matched.name, matched.id)
    return JSON.stringify({
      focused: true,
      subject: { id: subject.id, name: subject.name },
      node: {
        id: matched.id,
        key: matched.node_key,
        name: matched.name,
        summary: String(matched.summary || '').slice(0, 120),
        mastery: matched.mastery,
      },
      message: `已在图谱中聚焦「${matched.name}」`,
    })
  },

  patch_knowledge_graph: async ({ call, args, ctx }) => {
    const { subject } = await resolveSubjectFromArgs(args, ctx.studySubjectId())
    if (!subject) return missingSubject
    let add = parseGraphNodeInputs(args.add ?? args.nodes)
    if (!add.length) add = collectGraphNodes(args, call.arguments)
    const update = Array.isArray(args.update) ? args.update as StudyGraphNodePatch[] : []
    const removeIds: number[] = Array.isArray(args.remove_ids) ? args.remove_ids : []
    if (!add.length && !update.length && !removeIds.length) {
      return JSON.stringify({ error: '请提供要添加、更新或删除的节点，使用 add、update 或 remove_ids。' })
    }
    if (removeIds.some(id => !Number.isSafeInteger(id) || id <= 0)) return missingNode
    const payload = await databaseService.patchStudyGraph(subject.id, { add, update, remove_ids: removeIds })
    publishGraph(payload, ctx.markDrawingGraph, true)
    return JSON.stringify({
      ...summarizeGraph(payload),
      added: add.length,
      message: graphBuildMessage(payload),
    })
  },

  link_questions_to_knowledge: async ({ args, ctx }) => {
    const { subject, missing } = await resolveSubjectFromArgs(args, ctx.studySubjectId())
    if (missing) return missingSubject
    const rows = Array.isArray(args.questions) ? args.questions : []
    if (subject && rows.some((row: any) => row?.subject_id != null && Number(row.subject_id) !== subject.id)) return missingSubject
    // The association helper can create missing nodes. An explicit ID is a
    // reference to an existing node and must not trigger that fallback.
    const references = [args, ...rows].filter(row => row?.node_id != null)
    if (subject && references.length) {
      const { nodes } = await databaseService.getStudyGraph(subject.id)
      if (references.some(row => !matchGraphNode(nodes, row.node_id, String(row.node_name || '').trim()))) return missingNode
    }
    const ids = parseQuestionIds(args)
    const hints = [
      ...rows.map((item: any) => ({
        questionId: Number(item?.question_id || item?.id),
        question: String(item?.question || ''),
        knowledge_point: String(item?.knowledge_point || '').trim() || undefined,
        node_name: String(item?.node_name || '').trim() || undefined,
        node_id: Number(item?.node_id) > 0 ? Number(item.node_id) : undefined,
        parent_name: String(item?.parent_name || '').trim() || undefined,
        subject_id: Number(item?.subject_id) > 0 ? Number(item.subject_id) : subject?.id,
      })),
      ...ids.map((id) => ({
        questionId: id,
        knowledge_point: String(args.knowledge_point || '').trim() || undefined,
        node_name: String(args.node_name || '').trim() || undefined,
        node_id: Number(args.node_id) > 0 ? Number(args.node_id) : undefined,
        parent_name: String(args.parent_name || '').trim() || undefined,
        subject_id: subject?.id,
      })),
    ].filter((item) => item.questionId > 0)
    if (!hints.length) return JSON.stringify({ error: '需要 question_id 或 question_ids' })
    const result = await associateQuestionsToKnowledge(hints, {
      subjectId: subject?.id,
      createMissing: true,
    })
    if (result.created || result.linked) notifyStudyGraph(subject?.id)
    return JSON.stringify({
      linked: result.linked,
      created_nodes: result.created,
      skipped: result.skipped,
      knowledge: result.links.slice(0, 30).map((item) => ({
        question_id: item.question_id,
        node_id: item.node_id,
        node_name: item.node_name,
        subject_id: item.subject_id,
        subject_name: item.subject_name,
      })),
      message: result.linked
        ? `已把 ${result.linked} 道题目关联到知识点${result.created ? `，并新建了 ${result.created} 个节点` : ''}`
        : '未关联。请确认科目和知识点，在有同名节点时指定上级章节或准确的 node_id。',
    })
  },

  list_recent_wrong_questions: async ({ args, ctx }) => {
    const { subject, missing } = await resolveSubjectFromArgs(args, ctx.studySubjectId(), { allowPartial: true })
    if (missing) return missingSubject
    const folder = args.folder_id != null || args.folder_name
      ? await resolveFolder(args.folder_id, args.folder_name)
      : null
    const node = await questionNode(subject?.id, args)
    if (!node && (args.node_id != null || args.node_name)) return missingNode
    const nodeName = node?.name
    const days = Math.min(365, Math.max(1, Number(args.days) || 30))
    const limit = Math.min(40, Math.max(1, Number(args.limit) || 20))
    const items = await databaseService.listRecentWrongQuestions({
      subjectId: node ? undefined : subject?.id,
      nodeId: node?.id,
      folderId: folder?.id,
      days,
      limit,
      unresolvedOnly: args.unresolved_only === true,
    })
    const questions = items.length
      ? await databaseService.getQuestionsByIds(items.map((item) => item.question_id))
      : []
    const byId = new Map(questions.map((item) => [item.id, item]))
    const hydrated = await withPractice(items.map((item) => byId.get(item.question_id)).filter(Boolean) as typeof questions)
    const extra = new Map(items.map((item) => [item.question_id, item]))
    const scope = nodeName
      ? `「${nodeName}」`
      : subject
        ? `「${subject.name}」`
        : folder
          ? `「${folder.name}」`
          : '全部题库'
    rememberListed(ctx.sessionId, hydrated)
    return clipToolResult(JSON.stringify({
      scope,
      days,
      count: hydrated.length,
      questions: hydrated.map((item) => {
        const wrong = extra.get(item.id)
        return {
          ...item,
          lastWrongAnswer: wrong?.last_wrong_answer || '',
          lastWrongNote: wrong?.last_wrong_note || '',
          lastWrongTime: wrong?.last_wrong_time || '',
          wrongCount: wrong?.wrong_count || 0,
        }
      }),
      message: hydrated.length
        ? `最近 ${days} 天${scope}有 ${hydrated.length} 道答错过的题。recent 从早到晚，true=对，false=错。`
        : `最近 ${days} 天${scope}没有答错过的题。`,
    }))
  },

  list_knowledge_questions: async ({ args, ctx }) => {
    const { subject, missing } = await resolveSubjectFromArgs(args, ctx.studySubjectId(), { allowPartial: true })
    if (missing) return missingSubject
    const node = await questionNode(subject?.id, args)
    if (!node) return missingNode
    const { id: resolvedId, name: nodeName } = node
    const questionIds = await databaseService.listNodeQuestions(resolvedId)
    const questions = questionIds.length ? await databaseService.getQuestionsByIds(questionIds) : []
    return JSON.stringify({
      node_id: resolvedId,
      node_name: nodeName,
      count: questions.length,
      questions: await withPractice(questions.slice(0, 40)),
    })
  },

  merge_subjects: async ({ args }) => {
    const subjects = await databaseService.listStudySubjects()
    const target = matchSubject(subjects, args.target_id ?? args.subject_id, args.target_name ?? args.subject_name)
    if (!target) return missingSubject
    const sourceIds = new Set<number>()
    const rawIds = Array.isArray(args.source_ids) ? args.source_ids : []
    for (const value of rawIds) {
      const found = matchSubject(subjects, value, undefined)
      if (!found) return missingSubject
      if (found.id !== target.id) sourceIds.add(found.id)
    }
    const names = Array.isArray(args.source_names) ? args.source_names : []
    for (const name of names) {
      const found = matchSubject(subjects, undefined, name)
      if (!found) return missingSubject
      if (found.id !== target.id) sourceIds.add(found.id)
    }
    if (!sourceIds.size) return JSON.stringify({ error: '请提供要并入的 source_ids 或 source_names' })
    const merged = await databaseService.mergeStudySubjects(target.id, [...sourceIds])
    notifyStudyGraph(merged.id)
    openStudyGraphPane(merged.id)
    return JSON.stringify({
      ...summarizeSubjects([merged])[0],
      merged_from: [...sourceIds],
      message: `已把 ${sourceIds.size} 个科目并入「${merged.name}」`,
    })
  },

  split_subject: async ({ args, ctx }) => {
    // For a single split, name is the new subject, never the source.
    const { subject } = await resolveSubjectFromArgs({ ...args, name: undefined }, ctx.studySubjectId())
    if (!subject) return missingSubject
    const payload = await databaseService.getStudyGraph(subject.id)
    const resolvePartNodes = (ids: unknown, names: unknown) => {
      const set = new Set<number>()
      for (const value of Array.isArray(ids) ? ids : []) {
        const id = Number(value)
        if (payload.nodes.some((item) => item.id === id)) set.add(id)
      }
      for (const raw of Array.isArray(names) ? names : []) {
        const name = String(raw || '').trim()
        if (!name) continue
        const exact = payload.nodes.find((item) => item.name === name)
        const fuzzy = exact ? [exact] : payload.nodes.filter((item) => item.name.includes(name) || name.includes(item.name))
        if (fuzzy.length === 1) set.add(fuzzy[0].id)
      }
      return [...set]
    }
    const rawParts = Array.isArray(args.parts) ? args.parts : []
    const parts = rawParts.length
      ? rawParts.map((part: any) => ({
        name: String(part?.name || '').trim(),
        description: String(part?.description || ''),
        node_ids: resolvePartNodes(part?.node_ids, part?.node_names),
      }))
      : [{
        name: String(args.name || '').trim(),
        description: String(args.description || ''),
        node_ids: resolvePartNodes(args.node_ids, args.node_names),
      }]
    const valid = parts.filter((part) => part.name && part.node_ids.length)
    if (!valid.length) {
      return JSON.stringify({ error: '请提供要拆出的科目名，以及 node_ids 或准确的章/节名' })
    }
    const result = await databaseService.splitStudySubject(subject.id, valid)
    notifyStudyGraph(subject.id)
    for (const created of result.created) notifyStudyGraph(created.id)
    return JSON.stringify({
      original: summarizeSubjects([result.original])[0],
      created: summarizeSubjects(result.created),
      message: `已从「${subject.name}」拆出 ${result.created.map((item) => item.name).join('、')}`,
    })
  },

  evaluate_study_progress: async ({ call, args, ctx }) => {
    const { subject } = await resolveSubjectFromArgs(args, ctx.studySubjectId())
    if (!subject) {
      return JSON.stringify({ error: '找不到科目，请先挂上学习状态或指定 subject_id' })
    }
    const hint = String(args.hint || args.notes || args.topic || '').trim()
    ctx.scheduleEval({
      subjectId: subject.id,
      hint,
      stepId: call.id,
    })
    return JSON.stringify({
      started: true,
      subject_id: subject.id,
      name: subject.name,
      message: '掌握度评估已交给后台助手，评估完会告诉用户。继续对话即可，不要等待评估结束，也不要口头打分。',
    })
  },
}
