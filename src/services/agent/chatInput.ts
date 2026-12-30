import type { AgentChatQuote } from './chatTypes'
import { formatQuizOptionQuote } from './quizAttemptText'

export const quoteKey = (quote: AgentChatQuote) => typeof quote === 'string'
  ? 'text:' + quote
  : JSON.stringify([quote.messageId, quote.stepId, quote.uid, quote.key])

// 编辑器和消息气泡只显示用户正文，计入上下文、发给模型时再拼入完整引用。
export const formatChatInput = (text: string, quotes: AgentChatQuote[] = []) => [
  ...quotes.map(quote => typeof quote === 'string' ? quote.replace(/^/gm, '> ') : formatQuizOptionQuote(quote)),
  text,
].filter(Boolean).join('\n\n')
