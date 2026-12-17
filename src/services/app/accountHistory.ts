import { remoteJson } from './remoteHttp'

export interface PointsUsage {
  id: string
  model: string
  status: 'completed' | 'refunded' | 'reserved' | 'uncertain'
  actual_nano_cny: number
  nano_cny_per_question_call: number
  charged_calls: number
  created_at: string
  input_tokens: number
  output_tokens: number
  cached_tokens: number
}
export interface PointsHistory {
  requests: PointsUsage[]
  summary?: PointsSummary
  next_cursor?: string
  remaining_calls: number
  shared_dorm_balance: boolean
  nano_cny_per_question_call: number
}
export interface PointsSummary {
  total_count: number
  by_model: Record<string, number>
  by_day: Record<string, number>
  tokens_by_model?: Record<string, number>
}
interface PointsHistoryQuery {
  from: Date
  until: Date
  limit: number
  cursor: string
}
export function getPointsHistory(signal: AbortSignal, query: PointsHistoryQuery) {
  const params = new URLSearchParams({
    limit: String(query.limit),
    from: query.from.toISOString(),
    until: query.until.toISOString(),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  })
  if (query.cursor) params.set('cursor', query.cursor)
  return remoteJson<PointsHistory>(`https://webapi.zerrorai.com/ai/billing?${params}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  })
}

export async function getDailyPointsUsage(signal: AbortSignal, range: Pick<PointsHistoryQuery, 'from' | 'until'>) {
  const page = await getPointsHistory(signal, { ...range, limit: 1, cursor: '' })
  if (!page.summary) throw new Error('每日消耗暂时无法加载')
  return page.summary.by_day
}

export function pointsConsumed(item: PointsUsage): number | undefined {
  if (item.status !== 'completed' && item.status !== 'refunded') return
  const unit = Number(item.nano_cny_per_question_call)
  const amount = Number(item.actual_nano_cny)
  if (!(unit > 0) || !Number.isFinite(unit) || !Number.isFinite(amount) || amount < 0) return
  const points = amount / unit
  return Number.isFinite(points) ? points : undefined
}

const pointsFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })
const compactPointsFormat = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 })

export function formatConsumedPoints(points?: number | null): string {
  if (points == null || !Number.isFinite(points)) return '—'
  if (points > 0 && points < 0.000001) return '<0.000001'
  return pointsFormat.format(points)
}

export function formatCompactPoints(points?: number | null): string {
  if (points == null || !Number.isFinite(points) || Math.abs(points) < 1) return formatConsumedPoints(points)
  return compactPointsFormat.format(points)
}

export function usageWithUnit(amount: number | null | undefined, unit: '积分' | 'Token' = '积分') {
  const compact = formatCompactPoints(amount)
  if (compact === '—') return { value: compact, unit: '' }
  const magnitude = compact.match(/[万亿]+$/)?.[0] ?? ''
  const value = magnitude ? compact.slice(0, -magnitude.length) : compact
  return { value, unit: magnitude && unit === 'Token' ? `${magnitude} Token` : `${magnitude}${unit}` }
}

export function consumedPoints(item: PointsUsage, format = formatConsumedPoints): string {
  return format(pointsConsumed(item))
}
