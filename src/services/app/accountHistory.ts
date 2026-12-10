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
  next_cursor?: string
  remaining_calls: number
  shared_dorm_balance: boolean
  nano_cny_per_question_call: number
}
export const getPointsHistory = (signal: AbortSignal, cursor = '') =>
  remoteJson<PointsHistory>(`https://webapi.zerrorai.com/ai/billing?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  })

export function pointsConsumed(item: PointsUsage): number | undefined {
  if (item.status !== 'completed' && item.status !== 'refunded') return
  const unit = Number(item.nano_cny_per_question_call)
  const amount = Number(item.actual_nano_cny)
  if (!(unit > 0) || !Number.isFinite(unit) || !Number.isFinite(amount) || amount < 0) return
  const points = amount / unit
  return Number.isFinite(points) ? points : undefined
}

const pointsFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })

export function formatConsumedPoints(points: number): string {
  if (points > 0 && points < 0.000001) return '<0.000001'
  return pointsFormat.format(points)
}

export function consumedPoints(item: PointsUsage): string {
  const points = pointsConsumed(item)
  return points === undefined ? '—' : formatConsumedPoints(points)
}
