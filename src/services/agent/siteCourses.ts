import type { ImportTaskStep } from '../app/importTasks'
import type { AgentChatMessage } from './chatTypes'
import { BUILTIN_WEBSITES, knownWebsite, normalizeWebsiteHost, websiteLabel } from './websiteIdentity'
import { isWebsiteRuntimeToolName, WEBSITE_TOOL_PREFIX } from './websiteRuntime/protocol'

export type SiteCourse = { site: string; siteName: string; id: string; title: string; teacher: string; cover?: string }
type Source = { id: string; host?: string }

function catalogSource(name: string, repository?: Source) {
  if (!isWebsiteRuntimeToolName(name) || !name.endsWith('__catalog')) return
  const id = name.slice(WEBSITE_TOOL_PREFIX.length, -'__catalog'.length).replaceAll('_', '-')
  if (repository && repository.id !== id) return
  const builtIn = BUILTIN_WEBSITES.find(site => site.id === id)
  // Older built-in catalog receipts predate the host field.
  const host = repository?.host ?? builtIn?.host
  if (typeof host !== 'string' || normalizeWebsiteHost(host) !== host || (builtIn && builtIn.host !== host)) return
  const extra = builtIn && 'coverHosts' in builtIn ? builtIn.coverHosts : []
  const imageHosts = builtIn || knownWebsite(host) ? [host, ...extra] : []
  return { site: id + '@' + host, siteName: websiteLabel(host), imageHosts }
}

// Cover CDNs are presentation-only. They must never be registered as login or account domains.
function coverUrl(value: unknown, allowed: string[]) {
  if (typeof value !== 'string' || value.length > 512 || !/^https:\/\/([a-z0-9.-]+)\/[\w./%-]+$/i.test(value)) return
  const host = normalizeWebsiteHost(value)
  if (host && allowed.some(domain => host === domain || host.endsWith('.' + domain))) return value
}

// Keep presentation URLs on the step, out of model history and tool arguments.
export function takeCourseCovers(name: string, result: unknown, repository?: Source) {
  const items = (result as { items?: unknown })?.items
  if (!Array.isArray(items)) return
  const source = catalogSource(name, repository)
  if (!source) return
  const covers: Record<string, string> = Object.create(null)
  for (const item of items) {
    if (item?.kind !== 'courses') continue
    const cover = coverUrl(item.cover, source.imageHosts)
    if (cover && typeof item.id === 'string') covers[item.id] = cover
    delete item.cover
  }
  return Object.keys(covers).length ? covers : undefined
}

function listedCourses(step: ImportTaskStep): SiteCourse[] {
  if (!isWebsiteRuntimeToolName(step.name) || !step.name.endsWith('__catalog') || step.status !== 'done' || !step.result) return []
  let data
  try { data = JSON.parse(step.result) } catch { return [] }
  if (data?.ok !== true || !data.repository?.id || data.result?.status !== 'listed' || !Array.isArray(data.result.items)) return []
  const source = catalogSource(step.name, data.repository)
  if (!source) return []
  return data.result.items.flatMap((row: any) => {
    if (row?.kind !== 'courses' || typeof row.id !== 'string' || typeof row.title !== 'string' || !row.title.trim()) return []
    return [{ site: source.site, siteName: source.siteName, id: row.id, title: row.title.trim(), teacher: typeof row.teacher === 'string' ? row.teacher.trim() : '',
      cover: coverUrl(step.siteCourseCovers?.[row.id] || row.cover, source.imageHosts) }]
  })
}

// Only reuse an image within this chat for the same course, class and teacher.
// The document-specific prefix of an open_id changes when the page reloads.
export function coursesByMessage(messages: AgentChatMessage[]) {
  const lists = new Map<string, SiteCourse[]>()
  const covers = new Map<string, string>()
  const key = (row: SiteCourse) => {
    const scoped = BUILTIN_WEBSITES.some(site => 'documentScopedCourseIds' in site && site.documentScopedCourseIds
      && row.site === site.id + '@' + site.host)
    const id = scoped ? row.id.match(/:\d+:\d+$/)?.[0] || row.id : row.id
    return JSON.stringify([row.site, id, row.title, row.teacher])
  }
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
