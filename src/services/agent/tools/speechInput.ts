import { invoke } from '@tauri-apps/api/core'
import { evalBrowserViewMain } from '../../browser/eval'
import speechInput from '../../browser/speechInput.js?raw'

type Input = { action: 'arm' | 'status' | 'cancel'; origin: string; selector?: string; nth?: number; text?: string; language?: string }

export async function handleSpeechInput(id: string, args: Input, signal?: AbortSignal) {
  const { action, origin, selector, nth, text, language } = args
  const invalid = (error: string) => JSON.stringify({ ok: false, reason: 'invalid', error })
  if (!['arm', 'status', 'cancel'].includes(action) || !origin) return invalid('请指定操作和当前网页来源')
  const dispatch = (data: object) => evalBrowserViewMain(id, speechInput.trim() + '(' + JSON.stringify(data) + ')')
  signal?.throwIfAborted()
  if (action !== 'arm') return JSON.stringify(await dispatch({ action, origin }))
  if (typeof text !== 'string' || !text.trim() || text.includes('{{secret:') || text.includes('\0') || [...text].length > 300 ||
    !['zh-CN', 'en-US'].includes(language || '') || typeof selector !== 'string' || !selector.trim() || selector.length > 500)
    return invalid('需要单个录音按钮的 CSS 选择器、语言和 300 字符以内的普通文本')
  if (nth !== undefined && (!Number.isSafeInteger(nth) || nth < 1)) return invalid('录音按钮序号从 1 开始')
  const page = await evalBrowserViewMain(id, '({origin:location.origin,href:location.href,documentTime:performance.timeOrigin,secure:isSecureContext})')
  if (!page?.secure || !page.documentTime || page.origin !== origin || !/^https?:\/\//.test(origin))
    return invalid('来源不匹配或当前页面不支持安全录音')
  // Only read a freshly generated clip. Never take a caller-supplied audio file or URL.
  const result = await invoke<{directory: string; clips: {file: string; duration_ms: number}[]}>('speech_synthesize',
    { texts: [text], language, rate: 0, play: false })
  signal?.throwIfAborted()
  const clip = result.clips[0]
  if (clip?.file !== '01.wav' || !(clip.duration_ms > 0)) return invalid('未得到合成音频')
  const wav = await invoke<string>('read_file_bytes', { path: result.directory + '/' + clip.file })
  const chunkSize = 360_000
  if (!wav || wav.length > 6 * chunkSize) return invalid('合成片段过长，请缩短本次输入')
  const binding = { origin, href: page.href, documentTime: page.documentTime }
  const transfer = wav.length > chunkSize ? crypto.randomUUID() : undefined
  let receipt
  try {
    for (let offset = 0; offset < wav.length; offset += chunkSize) {
      signal?.throwIfAborted()
      const part = { ...binding, transfer, offset, wav: wav.slice(offset, offset + chunkSize) }
      if (offset + chunkSize >= wav.length) {
        receipt = await dispatch({ ...part, action, selector, nth })
        break
      }
      // Native evaluation accepts at most 400,000 bytes per script.
      const staged = await dispatch({ ...part, action: 'stage' })
      if (!staged?.ok || staged.received !== offset + chunkSize) return invalid('合成音频传输中断，请重新核对页面')
    }
  } finally {
    if (transfer && !receipt?.ok) await dispatch({ ...binding, transfer, action: 'discard' }).catch(() => {})
  }
  if (signal?.aborted && receipt?.status === 'armed') {
    await dispatch({ action: 'cancel', origin }).catch(() => {})
    signal.throwIfAborted()
  }
  return JSON.stringify({ ...receipt, duration_ms: clip.duration_ms })
}
