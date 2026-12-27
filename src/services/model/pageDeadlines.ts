import { deadlineLabel, PAGE_TOOLS, pageExcerpts, usablePage } from './browserEvidence'

// Support exact calendar dates and abbreviated dates in a list. Do not
// interpret a chapter number, a bare time or a relative day as a date.
const calendar = /(?<![\d/])(?:(\d{4})\s*[年./-]\s*)?(\d{1,2})\s*([月/.-])\s*(\d{1,2})(?:\s*日)?(?![\d/])(?:[ T]+(\d{1,2})[:：](\d{2})(?!\d))?/g
type Stamp = { year: number; month: number; day: number; time: string }
const dates = (text: string) => Array.from(text.matchAll(calendar)).flatMap(match => {
  const [raw, yyyy, mm, sep, dd, hour, minute] = match
  const year = Number(yyyy || 0), month = Number(mm), day = Number(dd)
  if ((!year && sep !== '月' && sep !== '/') || (year && year < 1000) ||
    month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year || 2000, month, 0)).getUTCDate() ||
    Number(hour) > 23 || Number(minute) > 59) return []
  return [{ raw, at: match.index, year, month, day, time: hour ? Number(hour) + ':' + minute : '' }]
})
const supports = (source: Stamp, claim: Stamp) => source.month === claim.month && source.day === claim.day &&
  (!claim.year || claim.year === source.year) && (!claim.time || claim.time === source.time)
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s|[*_“”「」《》]/g, '')
  .replace(/第(\d+)[章节]/g, '$1').replace(/[:：·,，。|]+$/, '')

type RecordDate = Stamp & { title: string; raw: string }

// Only successful page reads in this turn can supply dates. Never treat a
// previous reply, finish summary, search argument or model-created note as proof.
export function createDeadlineReview(task = '') {
  // A request to look up a due date can also land on a page with no dates
  // at all. This fallback is only for unambiguous, text-only lookups.
  let lookup = deadlineLabel.test(task) && /查[询看]|核对|查一下|查下|什么时候|何时|几号|哪天|\b(?:check|when|what|find)\b/i.test(task)
    && !dates(task).length && !/设置|安排|创建|修改|提醒|建议|计划|推算|推测/.test(task)
  let readPage = false
  const records: RecordDate[] = []
  const seen = new Set<string>()
  const byTitle = new Map<string, RecordDate[]>()
  let missing = false
  function observe(name: string, result: string) {
    if (!PAGE_TOOLS.has(name)) {
      if (/^(?:browser_(?:site_|screenshot|eval|package_)|read_conversation_history|web_search)/.test(name)) lookup = false
      return
    }
    if (!lookup && !deadlineLabel.test(result)) return
    let data
    try { data = JSON.parse(result) } catch { return }
    if (lookup && usablePage(data) && typeof data.snapshot === 'string' && data.snapshot.trim()) readPage = true
    for (const { text } of pageExcerpts(data)) {
      if (lookup && dates(text).length) lookup = false
      const marker = deadlineLabel.exec(text)
      if (!marker) continue
      const after = text.slice(marker.index + marker[0].length)
      const unavailable = /未公布|未设置|暂无|待定|未显示|未指定|not (?:set|available)|^.{0,6}(?:—|--)\s*$/i.test(after)
      const before = text.slice(0, marker.index)
      const leading = dates(before).at(-1)
      const suffix = leading && /^\s*$/.test(before.slice(leading.at + leading.raw.length)) ? leading : undefined
      const following = dates(after)[0]
      const match = following && following.at <= 24 ? following : suffix
      if ((!match && !unavailable) || seen.has(text) || seen.size >= 512) continue
      const title = normalize(match && match === suffix ? before.slice(0, match.at) : before).replace(/的$/, '')
      seen.add(text)
      const named = title.length >= 2 && title.length <= 100
      if (named && !byTitle.has(title)) byTitle.set(title, [])
      if (unavailable || !match) { missing = true; continue }
      const record = { ...match, title }
      records.push(record)
      byTitle.get(title)?.push(record)
    }
  }

  // Match an explicit item independently of other dates on the same page.
  // In particular, item 2 must not match the end of item 12.
  function forItem(prefix: string) {
    const key = normalize(prefix)
    let best = ''
    for (const title of byTitle.keys()) {
      if (title.length <= best.length) continue
      const pos = key.lastIndexOf(title)
      if (pos < 0 || (pos && /^\d/.test(title) && /\d/.test(key[pos - 1]))) continue
      if (key.length - pos - title.length > 24) continue
      best = title
    }
    return best
  }

  function lineReader() {
    let section = false
    let dueColumn = -1
    return (line: string) => {
      if (!line.includes('|')) dueColumn = -1
      else if (!/\d/.test(line) && !/^[\s:|-]+$/.test(line)) {
        dueColumn = line.split('|').findIndex(cell => deadlineLabel.test(cell))
      }
      if (!line.trim() || /^\s*#/.test(line)) section = false
      if (!line.includes('|') && !/\d/.test(line) && deadlineLabel.test(line) && /[:：]|^\s*#/.test(line)) section = true
      return line.split(/(?<=[。！？；;])/).map(sentence => {
        const claims = dates(sentence)
        let previous = 0, year = 0
        let out = '', series = false
        for (const claim of claims) {
          const prefix = sentence.slice(previous, claim.at)
          previous = claim.at + claim.raw.length
          const next = sentence.slice(previous, previous + 20)
          const inTable = dueColumn >= 0 && line.includes('|')
          const column = inTable ? sentence.slice(0, claim.at).split('|').length - 1 : -1
          const item = inTable ? sentence.slice(0, claim.at).split('|').find(cell => cell.trim()) || '' : prefix
          const title = forItem(item)
          const named = byTitle.get(title)
          const continued = series && /^[\s*、,，~～至到—-]+$/.test(prefix)
          const field = prefix.split(/[，,；;]/).at(-1)!
          const otherDate = /开始|开课|公布|发布|更新|建议|计划|提醒|假设|预计|推测|推荐|start|published|suggested/i.test(field)
            || /^\s*(?:开课|开始|发布|更新|开放|提交|完成)/.test(next)
          const deadline = deadlineLabel.test(field) || /^[\s*]*(?:前|为)?(?:截止|到期)/.test(next)
          // A title may also be followed by a score (3/5), a completion
          // date, or a start column. Only bind a direct date or a due field.
          const key = normalize(prefix)
          const direct = title && (claim.year || claim.raw.includes('月')) &&
            /^(?:为|是)?$/.test(key.slice(key.lastIndexOf(title) + title.length))
          series = inTable ? column === dueColumn : continued || (!otherDate && Boolean(deadline || section || direct))
          year = claim.year || (continued ? year : 0)
          const sources = named ?? records
          let value = claim.raw
          if (series && !sources.some(source => supports(source, { ...claim, year }))) {
            // Keep unrelated facts. Only quote a corrected value when one
            // explicitly named item has a single unambiguous source.
            if (named?.length === 1 && !continued && !/不是|并非|不含|排除|\bnot\b|、|[0-9]\s*[-~～至到]/i.test(prefix)) {
              value = '（网页原文为 ' + named[0].raw + '）'
            } else if (continued || /^(?:\s*[*]*\s*)?(?:、|至|到|～|~)\s*[\d*]/.test(next)) {
              return sentence.match(/^\s*(?:[-*] )?/)![0] + '这组截止日期未能逐项核实。'
            } else {
              value = '（截止日期未核实）'
            }
          }
          out += prefix + value
        }
        return out + sentence.slice(previous)
      }).join('')
    }
  }

  const active = () => missing || records.length > 0 || (lookup && readPage)
  const check = (text: string) => active() ? text.split('\n').map(lineReader()).join('\n') : text
  // A date may straddle chunks. Only hold the unfinished line and check
  // completed lines once, before the UI can paint or persist a partial claim.
  function stream() {
    const read = lineReader()
    let end = 0, checked = ''
    return (text: string) => {
      const stop = text.lastIndexOf('\n') + 1
      if (stop <= end) return
      checked += text.slice(end, stop - 1).split('\n').map(read).join('\n') + '\n'
      end = stop
      return checked
    }
  }
  return { observe, check, stream, get active() { return active() } }
}
