export interface UsageDateRange {
  start: string
  end: string
}

const pad = (value: number) => String(value).padStart(2, '0')

export const usageDateKey = (date: Date) =>
  `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

export const usageDate = (key: string) => new Date(`${key}T00:00:00`)

export function offsetDays(date: Date, days: number) {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

export function recentUsageDates(days: number, today = new Date()): UsageDateRange {
  return { start: usageDateKey(offsetDays(today, 1 - days)), end: usageDateKey(today) }
}
