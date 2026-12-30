import type { ImportTaskStep } from '../../services/app/importTasks'
import type { AgentChatMessage } from '../../services/agent/chatTypes'
import { campusPaperSource, paperLabel } from '../../services/agent/campusPaper'

export interface CatalogItem {
  id: number
  name: string
  questions?: number
  folders?: number
  tag_name?: string
  year?: number
  archived?: boolean
}

export interface CampusCatalog {
  campus: string
  campusId?: number
  covers?: Record<number, string>
  course?: { id: number; name: string; image?: string }
  items: CatalogItem[]
}

const positiveId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0
const count = (n: unknown) => n === 0 || positiveId(n) ? n : undefined
const text = (s: unknown) => typeof s === 'string' ? s.trim() : ''
const yearOf = (value: unknown) => /^\d{4}$/.test(String(value)) && Number(value) > 0 ? Number(value) : undefined

// 题名可能自带分隔符，优先使用工具返回的独立字段。
export function campusPaperHeading(step?: ImportTaskStep) {
  if (step?.name !== 'list_campus_questions' || step.status !== 'done' || !step.result) return
  let data
  try { data = JSON.parse(step.result) } catch { return }
  if (!data || data.error || data.truncated || !positiveId(data.paper_id) || !text(data.paper)) return
  const title = text(data.paper)
  const paper = { id: data.paper_id, tag_name: text(data.tag), year: yearOf(data.year) }
  return { title, source: campusPaperSource(paper, title !== '试卷 ' + paper.id) }
}

// 点击目标只取自成功的工具回执。保留原文作为缺字段、截断或旧格式下的退路。
function parseCatalog(step: ImportTaskStep): CampusCatalog | undefined {
  if (step.status !== 'done' || !step.result) return
  const papers = step.name === 'list_campus_papers'
  if (!papers && step.name !== 'list_campus_courses') return
  let data
  try { data = JSON.parse(step.campusCatalogResult || step.result) } catch { return }
  if (!data || data.error || data.truncated || !text(data.campus)) return
  if (papers && (!positiveId(data.course_id) || !text(data.course))) return
  const rows = papers ? data.papers : data.courses
  if (!Array.isArray(rows) || !rows.length || rows.length !== data.count) return
  const items: CatalogItem[] = []
  const ids = new Set<number>()
  for (const row of rows) {
    const id = papers ? row?.paper_id : row?.course_id
    if (!positiveId(id) || !text(row.name) || ids.has(id)) return
    ids.add(id)
    items.push({
      id, name: text(row.name), questions: count(row.question_count),
      ...papers
        ? { tag_name: text(row.tag), year: yearOf(row.year), archived: row.archived === true }
        : { folders: count(row.folder_count) },
    })
  }
  return {
    campus: text(data.campus), campusId: positiveId(data.campus_id) ? data.campus_id : undefined,
    covers: step.campusCovers,
    course: papers ? { id: data.course_id, name: text(data.course) } : undefined, items,
  }
}

// 找题、出题和修改时也会查询目录，只展示本轮最后实际交付的目录。
export function campusCatalogFor(message: AgentChatMessage, request: string) {
  if (message.kind || message.role !== 'assistant' || message.status !== 'done' || message.taskOutcome && message.taskOutcome !== 'completed') return
  if (/表格|制表|导出|\b(?:csv|excel|xlsx|table)\b/i.test(request)) return
  for (let index = (message.steps?.length ?? 0) - 1; index >= 0; index--) {
    const step = message.steps[index]
    if (step.name === 'present_quiz') return
    if (!step.name?.includes('_campus_')) continue
    const catalog = parseCatalog(step)
    return catalog ? { step, catalog } : undefined
  }
}

// 旧版回复可能逐个复述所有课名或试卷编号。明确要求分析或明细时保留全文。
export function repeatsCatalog(content: string, catalog: CampusCatalog, request: string) {
  if (hasCatalogTable(content, catalog)) return true
  if (content.length < 140 || !/、|^[ \t]*[-*+]\s/m.test(content)
    || /分析|比较|对比|排名|排序|统计|明细|编号|逐[个份一项]|列出|详细|汇总|推荐|\bid\b/i.test(request)) return false
  const names = new Set(catalog.items.map(item => catalog.course ? paperLabel(item.name).title : item.name))
  const repeated = [...names].filter(name => name.length > 1 && content.includes(name)).length
  if (repeated >= 5 && repeated >= names.size * .8) return true
  if (!catalog.course) return false
  const numbers = new Set(content.match(/\d{3,}/g))
  const ids = catalog.items.filter(item => numbers.has(String(item.id))).length
  return ids >= 8 && ids >= catalog.items.length * .8
}

// 只折叠由本次目录生成的旧版表格。保留完整回答，可随时展开、复制和引用。
export function hasCatalogTable(content: string, catalog: CampusCatalog) {
  if (!content.includes('|')) return false
  const lines = content.split(/\r?\n/)
  let fence = ''
  for (let i = 0; i < lines.length - 2; i++) {
    const header = lines[i].trim()
    if (/^(```|~~~)/.test(header)) {
      if (!fence) fence = header.slice(0, 3)
      else if (header.startsWith(fence)) fence = ''
      continue
    }
    if (fence || !header.includes('|') || !/课程|课名|试卷|名称|作业|标题/.test(header)
      || !/目录|数量|题|类型|份数|平台|编号|ID/i.test(header)) continue
    if (!/^\s*\|?\s*:?-+:?\s*\|\s*:?-+/.test(lines[i + 1])) continue
    for (let j = i + 2; j < lines.length && lines[j].includes('|'); j++) {
      const cells = lines[j].split('|').map(cell => cell.trim().replace(/^\*\*|\*\*$/g, ''))
      if (catalog.items.some(item => cells.includes(item.name) || (catalog.course && cells.includes(paperLabel(item.name).title)))) return true
    }
  }
  return false
}

// 名称只用于展示和检索，选中、翻页和打开始终按独立记录处理。
export function filterCatalog(items: CatalogItem[], query: string, platform?: string, year?: number) {
  const terms = query.trim().toLowerCase().replace(/(\d{4})\s*级/g, '$1').split(/\s+/).filter(Boolean)
  return items.filter(item => {
    if (platform != null && (item.tag_name || '') !== platform) return false
    if (year != null && (item.year || 0) !== year) return false
    const text = [item.name, item.tag_name, item.year, '#' + item.id].join(' ').toLowerCase()
    return terms.every(term => term.startsWith('#') ? term === '#' + item.id : text.includes(term))
  })
}
