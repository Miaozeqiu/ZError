import { databaseService } from '../../app/database'
import { parseDifficulty, parseImportance, parseMastery } from '../../../utils/question/questionMetrics'
import { requestAgentApproval } from '../agentApproval'
import type { ChatToolHandler } from '../toolContext'
import {
  notifyFoldersChanged,
  parseQuestionIds,
  resolveFolder,
  resolveWriteFolder,
  summarizeQuestion,
} from '../toolShared'
import { questionPage, questionRange, questionText } from './questionPages'

const writeParent = async (args: { parent_id?: number; parent_name?: string }, allowRoot = false) => {
  if (allowRoot && args.parent_id === undefined && args.parent_name === undefined) return { id: 0, name: '最外层' }
  const parent = await resolveWriteFolder(args.parent_id, args.parent_name)
  if (!parent) throw new Error('请指定准确的父文件夹，最外层请传 parent_id=0')
  return parent
}

async function serverConfig(action: 'config' | 'ocs_json') {
  const { readQuestionServerConfig } = await import('../../questionServer/control')
  return JSON.stringify({ ok: true, action, changed: false, ...await readQuestionServerConfig(action === 'ocs_json') })
}

export const folderToolHandlers: Record<string, ChatToolHandler> = {
  // Compatibility with existing CLI calls and saved conversations.
  get_question_server_config: ({ args }) => serverConfig(args.include_json === true ? 'ocs_json' : 'config'),

  question_server: async ({ args, ctx, call }) => {
    const { action } = args
    if (action === 'config' || action === 'ocs_json') return serverConfig(action)
    if (action !== 'status' && action !== 'start' && action !== 'stop') {
      return JSON.stringify({ ok: false, error: '请选择 status、config、ocs_json、start 或 stop' })
    }
    const { readQuestionServer, controlQuestionServer } = await import('../../questionServer/control')
    const before = await readQuestionServer()
    if (action === 'status' || before.running === (action === 'start')) {
      return JSON.stringify({ ok: true, action, changed: false, ...before })
    }
    // 只信任 CLI 直接发起的同一次工具调用。模型生成的参数不能代替用户确认。
    const cli = ctx.cliServerCall
    if (!cli || !call.id || cli.id !== call.id || cli.action !== action) {
      const allowed = !cli && !ctx.parentSessionId && !ctx.jobId && ctx.sessionId && await requestAgentApproval({
        sessionId: ctx.sessionId, kind: 'question_server', serverAction: action, signal: ctx.abort,
        title: action === 'start' ? '启动本机题库服务？' : '停止本机题库服务？',
        detail: action === 'start' ? '将监听已配置的端口。若已开启局域网访问，同一网络的设备也能连接。'
          : '停止后，OCS 等客户端将无法查题，当前请求会中断。',
      })
      if (!allowed) return JSON.stringify({ ok: false, action, denied: true, changed: false, ...before,
        error: '未获确认，未执行本次操作。请勿重复请求。' })
      // While a card is open, another session or the desktop controls can
      // change the service. Do not replay a start/stop already carried out.
      ctx.abort.throwIfAborted()
      const current = await readQuestionServer()
      if (current.running === (action === 'start')) {
        return JSON.stringify({ ok: true, action, changed: false, ...current })
      }
    }
    ctx.abort.throwIfAborted()
    const state = await controlQuestionServer(action, () => ctx.abort.throwIfAborted())
    if (state.running !== (action === 'start')) {
      return JSON.stringify({ ok: false, action, ...state, error: '本机题库服务状态与请求不符' })
    }
    return JSON.stringify({ ok: true, action, changed: true, ...state })
  },

  list_folders: async () => {
    const folders = await databaseService.getFolders()
    const stats = await databaseService.getFolderStats()
    const countMap = new Map(stats.map((item) => [item.folderId, item.questionCount]))
    return JSON.stringify({
      folders: folders.map((folder) => ({
        id: folder.id,
        name: folder.name,
        parentId: folder.parent_id ?? 0,
        questionCount: countMap.get(folder.id) ?? 0,
      })),
    })
  },

  get_folder_info: async ({ args }) => {
    const folder = await resolveFolder(args.folder_id, args.folder_name)
    if (!folder) return JSON.stringify({ error: '没有找到这个文件夹' })
    const path = await databaseService.getFolderPath(folder.id)
    const count = await databaseService.getFolderQuestionCount(folder.id)
    return JSON.stringify({
      id: folder.id,
      name: folder.name,
      parentId: folder.parent_id ?? 0,
      questionCount: count,
      path: path.map((item) => item.name).join(' / '),
    })
  },

  create_folder: async ({ args }) => {
    const name = String(args.name || '').trim()
    if (!name) return JSON.stringify({ error: '文件夹名称不能为空' })
    const parent = await writeParent(args, true)
    const parentId = parent.id
    const id = await databaseService.createFolder(name, parentId)
    notifyFoldersChanged(id)
    return JSON.stringify({
      id,
      name,
      parentId,
      parentName: parent?.name || '最外层',
      message: `已创建「${name}」`,
    })
  },

  rename_folder: async ({ args }) => {
    const folder = await resolveWriteFolder(args.folder_id, args.folder_name)
    if (!folder) return JSON.stringify({ error: '没有找到这个文件夹' })
    if (folder.id === 0) return JSON.stringify({ error: '默认文件夹不能重命名' })
    const newName = String(args.new_name || '').trim()
    if (!newName) return JSON.stringify({ error: '新名称不能为空' })
    await databaseService.renameFolder(folder.id, newName)
    notifyFoldersChanged(folder.id)
    return JSON.stringify({
      id: folder.id,
      oldName: folder.name,
      name: newName,
      message: `已把「${folder.name}」改成「${newName}」`,
    })
  },

  move_folder: async ({ args }) => {
    const folder = await resolveWriteFolder(args.folder_id, args.folder_name)
    if (!folder) return JSON.stringify({ error: '没有找到要移动的文件夹' })
    if (folder.id === 0) return JSON.stringify({ error: '默认文件夹不能移动' })
    const parent = await writeParent(args)
    const parentId = parent.id
    await databaseService.moveFolder(folder.id, parentId)
    notifyFoldersChanged(folder.id)
    return JSON.stringify({
      id: folder.id,
      name: folder.name,
      parentId,
      parentName: parent?.name || '最外层',
      message: `已把「${folder.name}」移到「${parent?.name || '最外层'}」`,
    })
  },

  delete_folder: async ({ args, ctx, call }) => {
    const { deleteQuestionFolder } = await import('../folderDeletion')
    const approval = ctx.cliDeleteCallId === call.id && Boolean(call.id)
      ? { cliConfirmed: true as const, assertActive: async () => ctx.abort.throwIfAborted() }
      : { chat: ctx }
    return JSON.stringify(await deleteQuestionFolder(args.folder_id, args.folder_name, args.delete_questions === true, approval))
  },

  list_questions: async ({ args, ctx }) => {
    if (args.question_id != null) {
      const scoped = args.folder_id != null || Boolean(args.folder_name)
      const folder = scoped ? await resolveFolder(args.folder_id, args.folder_name) : null
      if (scoped && !folder) return JSON.stringify({ error: '没有找到这个文件夹' })
      return questionText(args.question_id, args.offset, folder?.id)
    }
    const folder = args.folder_id != null || args.folder_name
      ? await resolveFolder(args.folder_id, args.folder_name)
      : await resolveFolder(0)
    if (!folder) return JSON.stringify({ error: '没有找到这个文件夹' })
    const range = questionRange(args, 20)
    const { page, pageSize, offset } = range
    const meta = { ...range, folderId: folder.id, folderName: folder.name, includeSubfolders: args.include_subfolders === true }
    const importance = args.importance == null ? undefined : parseImportance(args.importance)
    const mastery = args.mastery == null ? undefined : parseMastery(args.mastery)
    const difficulty = args.difficulty == null ? undefined : parseDifficulty(args.difficulty)
    if (args.include_subfolders === true) {
      let all = await databaseService.getQuestionsFromFolderAndSubfolders(folder.id)
      if (args.importance != null) all = all.filter((item) => (item.importance || 0) === importance)
      if (args.mastery != null) all = all.filter((item) => (item.mastery || 0) === mastery)
      if (args.difficulty != null) all = all.filter((item) => (item.difficulty || 0) === difficulty)
      return questionPage(ctx.sessionId, all.slice(offset, offset + pageSize), { ...meta, total: all.length })
    }
    const result = await databaseService.getPaginatedQuestions({
      folderId: folder.id,
      page,
      pageSize,
      importance: args.importance == null ? undefined : importance,
      mastery: args.mastery == null ? undefined : mastery,
      difficulty: args.difficulty == null ? undefined : difficulty,
    })
    return questionPage(ctx.sessionId, result.items.slice(offset % pageSize), { ...meta, total: result.total })
  },

  search_questions: async ({ args, ctx }) => {
    const keyword = String(args.keyword || '').trim()
    if (!keyword) return JSON.stringify({ error: '关键词不能为空' })
    const folder = args.folder_id != null || args.folder_name
      ? await resolveFolder(args.folder_id, args.folder_name)
      : null
    if ((args.folder_id != null || args.folder_name) && !folder) {
      return JSON.stringify({ error: '没有找到这个文件夹' })
    }
    const range = questionRange(args, 40)
    const { page, pageSize, offset } = range
    const result = await databaseService.searchQuestionsPage({
      keyword, folderId: folder?.id, page, pageSize, pendingCorrectionOnly: false, sortOrder: 'desc',
    })
    return questionPage(ctx.sessionId, result.items.slice(offset % pageSize), {
      ...range, keyword, folderId: folder?.id, folderName: folder?.name, total: result.total,
    })
  },

  move_questions: async ({ args }) => {
    const target = await resolveWriteFolder(args.folder_id, args.folder_name)
    if (!target) return JSON.stringify({ error: '没有找到目标文件夹' })
    const source = args.source_folder_id != null || args.source_folder_name
      ? await resolveWriteFolder(args.source_folder_id, args.source_folder_name)
      : null
    if ((args.source_folder_id != null || args.source_folder_name) && !source) {
      return JSON.stringify({ error: '没有找到源文件夹' })
    }

    const ids = parseQuestionIds(args)
    const keyword = String(args.keyword || '').trim()
    const selected = new Map<number, ReturnType<typeof summarizeQuestion>>()

    if (source) {
      const inFolder = await databaseService.getAIResponses(source.id)
      for (const item of inFolder) {
        if (ids.includes(item.id)) selected.set(item.id, summarizeQuestion(item))
      }
      if (keyword) {
        const found = await databaseService.searchQuestionsByTitle(keyword, source.id)
        for (const item of found.slice(0, 50)) selected.set(item.id, summarizeQuestion(item))
      }
    }

    if (ids.length && !source) {
      for (const id of ids) selected.set(id, summarizeQuestion({ id }))
    }

    if (keyword && !source) {
      const found = await databaseService.searchQuestionsByTitle(keyword)
      for (const item of found.slice(0, 50)) selected.set(item.id, summarizeQuestion(item))
    }

    const moving = [...selected.values()].slice(0, 50)
    if (!moving.length) {
      return JSON.stringify({ error: '没有找到要移动的题目，请先 list_questions 或 search_questions 拿到 Id' })
    }

    for (const item of moving) {
      await databaseService.moveQuestionToFolder(item.id, target.id)
    }
    notifyFoldersChanged(target.id)
    return JSON.stringify({
      moved: moving.length,
      questionIds: moving.map((item) => item.id),
      questions: moving.map((item) => item.question).filter(Boolean).slice(0, 12),
      targetId: target.id,
      targetName: target.name,
      sourceId: source?.id,
      sourceName: source?.name,
      message: `已把 ${moving.length} 道题目移到「${target.name}」`,
    })
  },

  update_question: async ({ args, ctx }) => {
    const id = args.question_id
    if (!Number.isSafeInteger(id) || id <= 0) return JSON.stringify({ error: '需要有效的本地 question_id' })
    const fields = ['question', 'options', 'answer', 'question_type'] as const
    const keys = fields.filter(key => Object.hasOwn(args, key))
    if (!keys.length) return JSON.stringify({ error: '请提供需要修改的题干、选项、答案或题型' })
    const patch: Partial<Record<typeof fields[number], string>> = {}
    for (const key of keys) {
      if (typeof args[key] !== 'string' || (key !== 'options' && !args[key].trim())) {
        return JSON.stringify({ error: key + ' 需为有效文字，只有选项可以清空' })
      }
      patch[key] = args[key].trim()
    }
    const [before] = await databaseService.getQuestionsByIds([id])
    if (before?.id !== id || (args.folder_id != null && args.folder_id !== (before.folder_id ?? 0))) {
      return JSON.stringify({ error: '没有在指定范围内找到这道本地题目，未修改' })
    }
    const changed = keys.filter(key => (before[key] ?? '') !== patch[key])
    if (changed.length) {
      ctx.abort.throwIfAborted()
      await databaseService.updateQuestion(id, patch)
      notifyFoldersChanged(before.folder_id)
      const [after] = await databaseService.getQuestionsByIds([id])
      if (after?.id !== id || keys.some(key => (after[key] ?? '') !== patch[key])) {
        return JSON.stringify({ ok: false, question_id: id, error: '写入后未核实题目内容，请重新读取后再处理' })
      }
    }
    return JSON.stringify({ ok: true, question_id: id, folder_id: before.folder_id ?? 0, updated: changed.length ? 1 : 0, changed })
  },

  update_question_metrics: async ({ args }) => {
    const ids = parseQuestionIds(args)
    if (!ids.length) return JSON.stringify({ error: '需要 question_id 或 question_ids' })
    const patch: { importance?: number; mastery?: number; difficulty?: number } = {}
    if (args.importance != null) patch.importance = parseImportance(args.importance)
    if (args.mastery != null) patch.mastery = parseMastery(args.mastery)
    if (args.difficulty != null) patch.difficulty = parseDifficulty(args.difficulty)
    if (!Object.keys(patch).length) return JSON.stringify({ error: '至少提供 importance、mastery 或 difficulty 之一' })
    for (const id of ids) {
      await databaseService.updateQuestion(id, patch)
    }
    notifyFoldersChanged()
    return JSON.stringify({
      updated: ids.length,
      questionIds: ids,
      ...patch,
      message: `已更新 ${ids.length} 道题目的指标`,
    })
  },

  get_practice_history: async ({ args }) => {
    const questionId = Number(args.question_id)
    if (!Number.isFinite(questionId) || questionId <= 0) {
      return JSON.stringify({ error: 'question_id 无效' })
    }
    const limit = Math.min(30, Math.max(1, Number(args.limit) || 10))
    const records = await databaseService.getPracticeHistory(questionId, limit)
    return JSON.stringify({
      questionId,
      count: records.length,
      records: records.map((item) => ({
        id: item.id,
        userAnswer: item.user_answer,
        correct: item.is_correct,
        note: item.note,
        source: item.source,
        time: item.create_time,
      })),
    })
  },

  add_practice_note: async ({ args }) => {
    const questionId = Number(args.question_id)
    const note = String(args.note || '').trim()
    if (!Number.isFinite(questionId) || questionId <= 0) {
      return JSON.stringify({ error: 'question_id 无效' })
    }
    if (!note) return JSON.stringify({ error: '备注不能为空' })
    const record = await databaseService.addPracticeRecord({
      questionId,
      userAnswer: '',
      isCorrect: false,
      note,
      source: 'agent-note',
    })
    return JSON.stringify({
      id: record.id,
      questionId,
      note,
      message: '已记下备注',
    })
  },
}
