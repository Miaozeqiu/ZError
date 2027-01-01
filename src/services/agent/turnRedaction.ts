import { redactNative } from '../security/secureStore'
import { redactText } from '../security/secretRedaction'
import type { AgentChatAttachment, AgentChatQuote } from './chatTypes'
import { parseFolderTokens, withFolderLabels } from './folderTokens'

type TurnFields = {
  content: string
  modelFacing: string
  quotes?: AgentChatQuote[]
  attachments?: AgentChatAttachment[]
  initialTitle?: string
}

// Fail closed if the bridge returns an incomplete response. Never merge an
// arbitrary native object with a file grant, quote locator or tool argument.
function checked(value: unknown) {
  if (typeof value !== 'string') throw new Error('安全检查未完成')
  return value
}

export async function redactTurnFields(fields: TurnFields, options: { unboundSiteCredentials: boolean }): Promise<TurnFields> {
  const { content, modelFacing, quotes, attachments, initialTitle } = fields
  const mask = (text: string) => redactText(text, options)
  const folders = parseFolderTokens(content)
  if (!quotes && !attachments && !modelFacing && !initialTitle && !folders.length) {
    return { content: checked(await redactNative(content, options)), modelFacing: '' }
  }
  // Redact labels before truncating or URL-encoding them. Paths used by the
  // native file picker stay local and never become model-visible names.
  const safe = await redactNative({
    content,
    ...(modelFacing ? { modelFacing } : {}),
    ...(initialTitle ? { title: mask(initialTitle) } : {}),
    quotes: (quotes ?? []).map(q => typeof q === 'string' ? { text: q } : { question: q.question, text: q.text }),
    ...(attachments && { files: attachments.map(file => ({
      name: mask(file.fileName),
      folderName: mask(file.folderName ?? ''), folderPath: mask(file.folderPath ?? ''),
    })) }),
    ...(folders.length ? { folders: folders.map(f => ({ folderName: mask(f.folderName), folderPath: mask(f.folderPath) })) } : {}),
  }, options)
  const text = checked(safe.content)
  return {
    content: folders.length ? withFolderLabels(text, folders.map((_, i) => ({
      folderName: checked(safe.folders?.[i]?.folderName), folderPath: checked(safe.folders?.[i]?.folderPath),
    }))) : text,
    modelFacing: modelFacing ? checked(safe.modelFacing) : '',
    initialTitle: initialTitle ? checked(safe.title) : undefined,
    quotes: quotes?.map((q, i) => {
      const text = checked(safe.quotes[i]?.text)
      return typeof q === 'string' ? text : { ...q, text, question: checked(safe.quotes[i].question) }
    }),
    attachments: attachments?.map((file, i) => ({
      ...file, fileName: checked(safe.files?.[i]?.name),
      ...(file.folderName != null && { folderName: checked(safe.files?.[i]?.folderName) }),
      ...(file.folderPath != null && { folderPath: checked(safe.files?.[i]?.folderPath) }),
    })),
  }
}
