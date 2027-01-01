import * as auth from '../app/auth'
import { secureFetch } from '../security/secureFetch'
import { ZE_AI_BASE_URL, ZE_IMAGE_ENDPOINT, type ImageSize } from './builtinPlatforms'
import type { ImageModel } from './configTypes'
import { transportFailure } from './transportError'

const MAX_BYTES = 16 * 1024 * 1024
const MAX_JSON_BYTES = Math.ceil(MAX_BYTES / 3) * 4 + 1024 * 1024
const IMAGE_TIMEOUT_MS = 15 * 60_000

/** 只向对话返回客户端生成的错误文案，网关原文可能含有签名 URL 或请求内容。 */
export class ImageGenerationError extends Error {
  constructor(message: string, readonly status?: 'failed' | 'uncertain' | 'expired') { super(message) }
}

async function readLimited(response: Response, limit: number, signal: AbortSignal) {
  const reader = response.body?.getReader()
  if (!reader) throw new ImageGenerationError('生图服务未返回图片。')
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    if (Number(response.headers.get('content-length')) > limit) throw new ImageGenerationError('生成结果过大。')
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > limit) throw new ImageGenerationError('生成结果过大。')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  const data = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length }
  return data
}

function imageFormat(bytes: string) {
  if (bytes.startsWith('\x89PNG\r\n\x1a\n')) return { mimeType: 'image/png', extension: 'png' }
  if (bytes.startsWith('\xff\xd8\xff')) return { mimeType: 'image/jpeg', extension: 'jpg' }
  if (bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP') return { mimeType: 'image/webp', extension: 'webp' }
  throw new ImageGenerationError('生图服务返回的图片格式不受支持。')
}

async function readImage(result: unknown, signal: AbortSignal) {
  const item = (result as { data?: Array<{ b64_json?: unknown; url?: unknown }> })?.data?.[0]
  let encoded = typeof item?.b64_json === 'string' ? item.b64_json : ''
  if (!encoded && typeof item?.url === 'string' && item.url.startsWith('data:image/')) encoded = item.url
  if (!encoded && typeof item?.url === 'string' && item.url.trim()) {
    // 临时链接只取一次。使用 WebView 的普通跨域请求，不向图片地址发送 ZE 令牌。
    const url = new URL(item.url, ZE_AI_BASE_URL)
    if (url.protocol !== 'https:' || url.username || url.password) throw new ImageGenerationError('图片下载地址无效。')
    const response = await fetch(url, { credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal })
    if (!response.ok) throw new ImageGenerationError('图片已生成，但下载失败。')
    const bytes = await readLimited(response, MAX_BYTES, signal)
    let binary = ''
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
    encoded = btoa(binary)
  }
  if (encoded.startsWith('data:image/') && encoded.includes(';base64,')) encoded = encoded.slice(encoded.indexOf(',') + 1)
  if (!encoded) throw new ImageGenerationError('生图服务未返回图片。')
  const bytes = atob(encoded)
  if (bytes.length > MAX_BYTES) throw new ImageGenerationError('生成的图片超过 16 MB。')
  const format = imageFormat(bytes)
  const imageUrl = `data:${format.mimeType};base64,${encoded}`
  if (typeof Image !== 'undefined') {
    const image = new Image()
    image.src = imageUrl
    await image.decode().catch(() => { throw new ImageGenerationError('生成的图片损坏，无法显示。') })
  }
  signal.throwIfAborted()
  return { ...format, imageUrl }
}

function responseError(status: number) {
  if (status === 401) return '登录已过期，请重新登录 ZError。'
  if (status === 402) return '题库额度不足，无法生成图片。'
  if (status === 403) return '当前账号没有本次生图权限。'
  if (status === 429) return '生图请求过于频繁，请稍后再试。'
  if (status === 400 || status === 422) return '生图服务未接受本次模型或画面描述。'
  if (status === 404) return '该生图模型暂不可用，请重新打开模型设置刷新目录。'
  return `生图请求未成功（HTTP ${status}）。`
}

type TaskState = 'queued' | 'processing'
interface ImageTask {
  id?: unknown
  status?: unknown
  poll_after_ms?: unknown
  usage?: { question_calls?: unknown }
}

function waitForPoll(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

function checkAccount(token: string) {
  if (auth.authToken.value !== token) throw new ImageGenerationError('登录账号已变更，已停止查询生图任务。')
}

function checkStatus(status: unknown) {
  if (status === 'failed') throw new ImageGenerationError('图片生成失败，已退款。', status)
  if (status === 'uncertain') throw new ImageGenerationError('生图结果待核对，已停止查询，请勿重复生成。', status)
  if (status === 'expired') throw new ImageGenerationError('生成的图片已过期。', status)
}

/** 只有可恢复的传输错误返回 null。明确的终态、权限或协议错误会立即停止。 */
async function exchange(url: string, init: RequestInit, token: string, signal: AbortSignal): Promise<ImageTask | null> {
  const request = new AbortController()
  const timer = setTimeout(() => request.abort(), 45_000)
  const attempt = AbortSignal.any([signal, request.signal])
  try {
    const response = await secureFetch(url, { ...init, signal: attempt, credentials: 'omit', cache: 'no-store', redirect: 'error' })
    const { status } = response
    if (!response.ok) {
      if (status === 401 && auth.authToken.value === token) {
        auth.clearAuthSession()
        auth.openLoginDialog()
      }
      if (status === 410) {
        void response.body?.cancel().catch(() => {})
        throw new ImageGenerationError('生成的图片已过期。', 'expired')
      }
      // 即使网关用了非 2xx 状态码，也不能把明确的终态当作断线重试。
      let failure: ImageTask | undefined
      try {
        const bytes = await readLimited(response, 64 * 1024, attempt)
        failure = JSON.parse(new TextDecoder().decode(bytes))
      } catch { /* 错误页可以不是 JSON，只依据 HTTP 状态处理。 */ }
      checkStatus(failure?.status)
      if (status === 408 || status >= 500 || (status === 429 && init.method === 'GET')) {
        // 若网关在超时响应中仍带回已受理的任务，直接转入查询。
        if (failure?.id && (failure.status === 'queued' || failure.status === 'processing')) return failure
        return null
      }
      if (status === 404 && init.method === 'GET') throw new ImageGenerationError('未找到生图任务，已停止查询。')
      throw new ImageGenerationError(responseError(status))
    }
    const bytes = await readLimited(response, MAX_JSON_BYTES, attempt)
    attempt.throwIfAborted()
    const task = JSON.parse(new TextDecoder().decode(bytes))
    if (!task || typeof task !== 'object') throw new ImageGenerationError('生图服务返回的任务信息无效。')
    return task
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ImageGenerationError) throw error
    if (request.signal.aborted || transportFailure(error) || error instanceof TypeError || error instanceof SyntaxError) return null
    throw new ImageGenerationError('无法读取生图任务，请检查登录和网络状态。')
  } finally {
    clearTimeout(timer)
  }
}

export async function requestGeneratedImage(
  model: ImageModel, prompt: string, signal: AbortSignal,
  options: { size?: ImageSize; onProgress?: (state: TaskState) => void } = {},
) {
  signal.throwIfAborted()
  if (model.apiProtocol !== 'openai-images' || model.endpoint !== ZE_IMAGE_ENDPOINT) throw new ImageGenerationError('生图接口不受支持。')
  const token = auth.authToken.value
  if (!token) throw new ImageGenerationError('请先登录 ZError。')
  const endpoint = new URL(ZE_IMAGE_ENDPOINT, ZE_AI_BASE_URL).href
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  // 参数、令牌和幂等键在重连期间保持不变。一旦取得任务 ID，后续请求只允许 GET。
  const submit = {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ model: model.modelId, prompt, size: options.size ?? 'auto', quality: 'auto',
      n: 1, response_format: 'b64_json', async: true }),
  }
  const deadline = new AbortController()
  const active = AbortSignal.any([signal, deadline.signal])
  const timer = setTimeout(() => deadline.abort(), IMAGE_TIMEOUT_MS)
  let taskId = ''
  let previous: TaskState | undefined
  let failures = 0
  try {
    while (true) {
      active.throwIfAborted()
      checkAccount(token)
      const task = taskId
        ? await exchange(`${endpoint}/${encodeURIComponent(taskId)}`, { method: 'GET', headers }, token, active)
        : await exchange(endpoint, submit, token, active)
      active.throwIfAborted()
      checkAccount(token)
      if (!task) {
        if (!taskId && failures >= 2) throw new ImageGenerationError('生图提交结果待核对，请勿重复生成。', 'uncertain')
        await waitForPoll(Math.min(2000 * 2 ** failures++, 15_000), active)
        continue
      }
      failures = 0
      checkStatus(task.status)
      if (!taskId) {
        const id = task.id
        if (typeof id !== 'string' || !id.trim() || id.length > 256 || id === '.' || id === '..' || /[\\/?#]/.test(id)) {
          throw new ImageGenerationError('生图服务未返回有效任务 ID，请勿重复生成。')
        }
        taskId = id
      } else if (task.id != null && task.id !== taskId) {
        throw new ImageGenerationError('生图任务 ID 不匹配，已停止查询。')
      }
      if (task.status === 'completed') {
        const image = await readImage(task, active)
        checkAccount(token)
        const used = task.usage?.question_calls
        const questionCalls = typeof used === 'number' && Number.isFinite(used) && used >= 0 ? used : undefined
        return { ...image, questionCalls }
      }
      if (task.status !== 'queued' && task.status !== 'processing') throw new ImageGenerationError('无法识别生图任务状态，已停止查询。')
      if (task.status !== previous) options.onProgress?.(task.status)
      previous = task.status
      const delay = task.poll_after_ms
      await waitForPoll(typeof delay === 'number' && delay > 0 ? Math.min(30_000, Math.max(1000, delay)) : 2000, active)
    }
  } catch (error) {
    signal.throwIfAborted()
    if (deadline.signal.aborted) throw new ImageGenerationError('生图等待超时，结果待核对，请勿重复生成。', 'uncertain')
    if (error instanceof ImageGenerationError) throw error
    throw new ImageGenerationError('未能获取有效图片，无法确认是否已计费。')
  } finally {
    clearTimeout(timer)
    if (auth.authToken.value === token) void auth.fetchAuthUser().catch(() => {})
  }
}
