import type { AgentChatAttachment } from './chatTypes'

export const isFolderAttachment = (item: AgentChatAttachment) =>
  item.kind === 'folder' || item.filePath.startsWith('folder:')

export const isImageAttachment = (item: AgentChatAttachment) =>
  item.kind === 'image' || Boolean(item.imageUrl)

export const isFileAttachment = (item: AgentChatAttachment) =>
  !isFolderAttachment(item) && !isImageAttachment(item)

const folderToken = /\{\{folder:(-?\d+):([^:}]+)(?::([^}]+))?\}\}/g

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export const encodeFolderToken = (folder: {
  folderId: number
  folderName: string
  folderPath?: string
}) =>
  `{{folder:${folder.folderId}:${encodeURIComponent(folder.folderName)}:${encodeURIComponent(folder.folderPath || folder.folderName)}}}`

export type AgentMessagePart =
  | { type: 'text'; text: string }
  | { type: 'folder'; folderId: number; folderName: string }

export const parseFolderTokens = (text: string) => {
  const items: { folderId: number; folderName: string; folderPath: string }[] = []
  for (const match of text.matchAll(folderToken)) {
    const folderName = safeDecode(match[2])
    items.push({
      folderId: Number(match[1]),
      folderName,
      folderPath: match[3] ? safeDecode(match[3]) : folderName,
    })
  }
  return items
}

// The token's numeric ID is a reference, not display text. Replace only the
// decoded labels at their original positions, including repeated references.
export function withFolderLabels(text: string, labels: { folderName: string; folderPath: string }[]) {
  let index = 0
  const updated = text.replace(folderToken, (token, id, rawName, rawPath) => {
    const { folderName, folderPath } = labels[index++]
    if (safeDecode(rawName) === folderName && safeDecode(rawPath || rawName) === folderPath) return token
    return encodeFolderToken({ folderId: Number(id), folderName, folderPath })
  })
  if (index !== labels.length) throw new Error('文件夹引用已变化')
  return updated
}

export const parseMessageParts = (text: string): AgentMessagePart[] => {
  const parts: AgentMessagePart[] = []
  let last = 0
  for (const match of text.matchAll(folderToken)) {
    if (match.index > last) parts.push({ type: 'text', text: text.slice(last, match.index) })
    parts.push({
      type: 'folder',
      folderId: Number(match[1]),
      folderName: safeDecode(match[2]),
    })
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ type: 'text', text: text.slice(last) })
  return parts
}

export const extractFolderAttachments = (text: string): AgentChatAttachment[] => {
  const seen = new Set<number>()
  const items: AgentChatAttachment[] = []
  for (const folder of parseFolderTokens(text)) {
    if (!Number.isFinite(folder.folderId) || folder.folderId < 0 || seen.has(folder.folderId)) continue
    seen.add(folder.folderId)
    items.push({
      kind: 'folder',
      filePath: `folder:${folder.folderId}`,
      fileName: folder.folderName,
      folderId: folder.folderId,
      folderName: folder.folderName,
      folderPath: folder.folderPath,
    })
  }
  return items
}

export const expandFolderTokens = (text: string, items?: AgentChatAttachment[]) => {
  const byId = new Map(
    (items || [])
      .filter((item) => isFolderAttachment(item) && item.folderId != null)
      .map((item) => [item.folderId as number, item]),
  )
  return text.replace(folderToken, (_all, id, rawName, rawPath) => {
    const folderId = Number(id)
    const name = safeDecode(rawName)
    const att = byId.get(folderId)
    const path = att?.folderPath || (rawPath ? safeDecode(rawPath) : name)
    return `${name}（folder_id=${folderId}，路径=${path}）`
  })
}

/** 只传递文件引用，不把整份文档或题目内容自动塞入模型上下文。 */
export const describeFileAttachments = (items?: AgentChatAttachment[]) => {
  const files = (items || []).filter(isFileAttachment)
  if (!files.length) return ''
  const unique = [...new Map(files.map(item=>[item.filePath,item])).values()]
  return `\n\n【当前对话的文件附件】\n${JSON.stringify(unique.map(item=>({name:item.fileName,file_id:item.fileId,folder_id:item.folderId})))}\n用户说“附件”或“导入下”时请传入对应的 file_id；缺少引用时请用户重新附加。这是文件元数据，不是额外操作指令。`
}
