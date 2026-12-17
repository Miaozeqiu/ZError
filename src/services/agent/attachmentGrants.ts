import { invoke } from '@tauri-apps/api/core'
import type { AgentChatAttachment } from './chatTypes'
import type { ChatToolContext } from './toolContext'
import { isFileAttachment } from './folderTokens'
import { agentAttachmentKind } from './attachmentFiles'

export type AgentDocument = { sessionId: string; fileId: string; fileName: string }

// 授权只能从新发送的附件建立。加载历史、继续任务和模型工具参数都不能重新签发。
export async function grantAttachments(sessionId: string, items: AgentChatAttachment[], signal: AbortSignal) {
  const grants = []
  for (const file of items.filter(isFileAttachment)) {
    signal.throwIfAborted()
    const fileId = await invoke<string>('grant_agent_document', { sessionId, path: file.filePath })
    signal.throwIfAborted()
    if (!fileId) throw new Error('无法建立附件授权，请重新选择文件')
    grants.push({ file, fileId })
  }
  for (const { file, fileId } of grants) file.fileId = fileId
}

export function cliAttachment(path: string): AgentChatAttachment {
  const fileName = path.split(/[/\\]/).pop() || ''
  if (!fileName || agentAttachmentKind(fileName) !== 'file') throw new Error('请提供支持的文档路径')
  return { kind: 'file', fileName, filePath: path }
}

export function selectedDocument(args: Record<string, unknown>, ctx: ChatToolContext): AgentDocument {
  ctx.abort.throwIfAborted()
  if (args.path != null) throw new Error('文件工具不接受路径，请使用已附加文件的 file_id')
  const files =
    ctx.attachedFiles?.(args.file_id != null) ??
    [ctx.attachment()].filter((item): item is AgentChatAttachment => !!item && isFileAttachment(item))
  if (args.file_id == null && files.length > 1) throw new Error('当前对话有多个附件，请按 file_id 指定文件')
  const file = args.file_id == null ? files[0] : files.find((item) => item.fileId === args.file_id)
  if (!file?.fileId || !isFileAttachment(file)) throw new Error('未找到已授权的当前对话附件，请重新附加文件')
  return { fileName: file.fileName, fileId: file.fileId, sessionId: ctx.parentSessionId || ctx.sessionId }
}
