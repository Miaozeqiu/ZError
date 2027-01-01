// A response status belongs to the transport. Do not search a provider's
// free-form detail, request IDs or tool output for bare three-digit numbers.
export function failureStatus(value: unknown): number | undefined {
  if (!value || typeof value !== 'object') return
  const row = value as { httpStatus?: unknown; status?: unknown; statusCode?: unknown; response?: { status?: unknown } }
  for (const status of [row.httpStatus, row.status, row.statusCode, row.response?.status]) {
    if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) return status
  }
}

export class ModelHttpError extends Error {
  readonly code?: string
  readonly param?: string
  constructor(readonly status: number, cause?: unknown) {
    const detail = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
    const prefix = 'HTTP ' + status
    super(detail.startsWith(prefix) ? detail : detail ? prefix + '：' + detail : `模型请求失败（${prefix}）。`)
    this.name = 'ModelHttpError'
    const fields = cause as { code?: unknown; param?: unknown } | null
    if (typeof fields?.code === 'string') this.code = fields.code
    if (typeof fields?.param === 'string') this.param = fields.param
  }
}

const transportCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND',
  'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT'])

export function transportFailure(value: unknown): boolean {
  if (failureStatus(value)) return false
  const error = value as { name?: string; code?: string; cause?: { code?: string }; message?: unknown } | null
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || error?.name === 'ModelRefusalError') return false
  if (error?.name === 'NetworkError' || transportCodes.has(error?.code ?? '') || transportCodes.has(error?.cause?.code ?? '')) return true
  // Compatibility for native IPC (string rejection) and browser fetch without
  // a typed network error. Only accept a transport's own diagnostic, never a
  // word like "timeout" or "unavailable" somewhere in a model's response.
  const message = typeof value === 'string' ? value : error?.message
  if (typeof message !== 'string') return false
  const text = message.trim().toLowerCase()
  return text.startsWith('networkerror:') || text.startsWith('error sending request for url')
    || text === 'failed to fetch' || text === 'fetch failed' || text === 'load failed'
    || text === 'network request failed' || text === 'networkerror when attempting to fetch resource.'
}
