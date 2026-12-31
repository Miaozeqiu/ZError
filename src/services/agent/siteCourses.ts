import type { ImportTaskStep } from '../app/importTasks'
import type { AgentChatMessage } from './chatTypes'

export type SiteCourse = { id: string; title: string; teacher: string; cover?: string }
const catalog = 'browser_site_chaoxing__catalog'
const coverUrl = (value: unknown) => typeof value === 'string' && value.length <= 512 &&
  /^https:\/\/(?:[a-z0-9-]+\.)*(?:chaoxing|ananas|chaoxingcdn)\.com\/[\w./%-]+$/i.test(value) ? value : ''

// Keep presentation URLs on the step, out of model history and tool arguments.
export function takeCourseCovers(name: string, result: unknown) {
  const items = (result as { items?: unknown })?.items
  if (name !== catalog || !Array.isArray(items)) return
  const covers: Record<string, string> = Object.create(null)
  for (const item of items) {
    if (item?.kind !== 'courses' || typeof item.id !== 'string') continue
    const cover = coverUrl(item.cover)
    if (cover) covers[item.id] = cover
    delete item.cover
  }
  return Object.keys(covers).length ? covers : undefined
}

function listedCourses(step: ImportTaskStep): SiteCourse[] {
  if (step.name !== catalog || step.status !== 'done' || !step.result) return []
  let data
  try { data = JSON.parse(step.result) } catch { return [] }
  if (data?.ok !== true || data.repository?.id !== 'chaoxing' || data.result?.status !== 'listed'
    || !Array.isArray(data.result.items)) return []
  return data.result.items.flatMap((row: any) => {
    if (row?.kind !== 'courses' || typeof row.id !== 'string' || typeof row.title !== 'string' || !row.title.trim()) return []
    return [{ id: row.id, title: row.title.trim(), teacher: typeof row.teacher === 'string' ? row.teacher.trim() : '',
      cover: coverUrl(step.siteCourseCovers?.[row.id] || row.cover) }]
  })
}

// Only reuse an image within this chat for the same course, class and teacher.
// The document-specific prefix of an open_id changes when the page reloads.
export function coursesByMessage(messages: AgentChatMessage[]) {
  const lists = new Map<string, SiteCourse[]>()
  const covers = new Map<string, string>()
  const key = (row: SiteCourse) => JSON.stringify([row.id.match(/:\d+:\d+$/)?.[0] || row.id, row.title, row.teacher])
  for (const message of messages) {
    if (message.role !== 'assistant' || message.status !== 'done') continue
    const rows = (message.steps || []).flatMap(listedCourses)
    if (!rows.length) continue
    lists.set(message.id, rows)
    for (const row of rows) if (row.cover) covers.set(key(row), row.cover)
  }
  for (const rows of lists.values()) {
    for (const row of rows) row.cover ||= covers.get(key(row))
  }
  return lists
}
