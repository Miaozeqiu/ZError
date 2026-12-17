import { invoke } from '@tauri-apps/api/core'
import { requestAgentApproval } from './agentApproval'
import { notifyFoldersChanged, resolveWriteFolder } from './toolShared'
import type { ChatToolContext } from './toolContext'

type DeletionPreview = {
  path: string[]
  parentId: number
  subfolders: number
  questions: number
  revision: string
}

type Approval = { chat: ChatToolContext } | { cliConfirmed: true; assertActive: () => Promise<void> }

// CLI 的确认必须来自入口参数。模型生成的工具参数不能替用户确认。
export async function deleteQuestionFolder(id: unknown, name: unknown, deleteQuestions: boolean, approval: Approval) {
  if ('cliConfirmed' in approval && approval.cliConfirmed !== true) throw new Error('删除目录需要顶层 confirm=true')
  const folder = await resolveWriteFolder(id, name)
  if (!folder) throw new Error('没有找到唯一匹配的文件夹，请先查看完整路径和 ID')
  if (!folder.id) throw new Error('默认文件夹不能删除')
  const preview = await invoke<DeletionPreview>('preview_folder_deletion', { id: folder.id })
  if (!preview.revision || preview.path.at(-1) !== folder.name || (folder.parent_id ?? 0) !== preview.parentId) {
    throw new Error('目录已变化，请重新核对后再删除')
  }
  const path = preview.path.join(' / ')
  const destination = preview.parentId === 0 ? '默认文件夹' : '父文件夹「' + preview.path.slice(0, -1).join(' / ') + '」'
  const effect = deleteQuestions ? '同时删除全部题目' : '保留全部题目并移到' + destination
  if ('chat' in approval) {
    const { sessionId, parentSessionId, abort } = approval.chat
    const allowed = await requestAgentApproval({
      sessionId: parentSessionId || sessionId,
      signal: abort,
      kind: 'delete_folder',
      title: '删除题库目录「' + path + '」？',
      detail:
        '目录 ID ' +
        folder.id +
        '，包含 ' +
        preview.subfolders +
        ' 个子目录、' +
        preview.questions +
        ' 道题。' +
        effect +
        '。此操作无法撤销。',
    })
    if (!allowed) return { ok: false, denied: true, error: '用户拒绝删除目录' }
    abort.throwIfAborted()
  } else await approval.assertActive()
  // 原生端在同一个写事务中复核子树、路径和题目身份，再实际删除。
  await invoke('delete_folder', { id: folder.id, deleteQuestions, expectedRevision: preview.revision })
  notifyFoldersChanged(preview.parentId)
  return {
    id: folder.id,
    name: folder.name,
    path,
    deleteQuestions,
    subfolders: preview.subfolders,
    questions: preview.questions,
    destinationId: deleteQuestions ? undefined : preview.parentId,
    message: '已删除「' + path + '」及其子目录，' + effect + '。',
  }
}
