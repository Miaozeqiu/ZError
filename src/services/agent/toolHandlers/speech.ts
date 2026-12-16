import { invoke } from '@tauri-apps/api/core'
import type { ChatToolHandler } from '../toolContext'

export const synthesizeSpeech: ChatToolHandler = async ({ args, ctx }) => {
  ctx.abort.throwIfAborted()
  const { texts, language, rate = 0, play = false } = args
  if (!Array.isArray(texts) || !texts.length || texts.length > 16 ||
    texts.some(s => typeof s !== 'string' || !s.trim() || s.includes('\0') || s.includes('{{secret:') || [...s].length > 300) ||
    texts.reduce((n, s) => n + [...s].length, 0) > (play ? 240 : 1600)) {
    return JSON.stringify({ ok: false, error: '请缩短朗读文本，移除空段和敏感凭据后重试。' })
  }
  try {
    const result = await invoke('speech_synthesize', { texts, language, rate, play })
    ctx.abort.throwIfAborted()
    return JSON.stringify(result)
  } catch (error) {
    ctx.abort.throwIfAborted()
    return JSON.stringify({ ok: false, error: String(error) })
  }
}
