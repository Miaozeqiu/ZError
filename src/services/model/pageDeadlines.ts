import { deadlineLabel, PAGE_TOOLS, pageExcerpts, selectedObservation, usablePage } from './browserEvidence'

// Keep a date and its clock as one claim across formatting and weekday
// labels. Never join through another field (e.g. "start" or "updated").
const calendar = /(?<![\d/])(?:(\d{4})\s*[年./-]\s*)?(\d{1,2})\s*([月/.-])\s*(\d{1,2})(?![\d/])(?:\s*日)?/g
const clock = /(?<!\d)(?<!\d[:：])([01]?\d|2[0-3])[:：]([0-5]\d)(?:[:：]([0-5]\d))?(?!\d|[:：]\d)/g
type Stamp = { year: number; month: number; day: number; time: string }
type Mention = Stamp & { raw: string; at: number }
function clockGap(text: string) {
  if (text.length > 32) return false
  const gap = text.normalize('NFKC').replace(/[\s*_]/g, '')
  return /^(?:\(?(?:周|星期|礼拜)[一二三四五六日天]\)?)?,?(?:T|at|的|时间[为是]?)?$/i.test(gap)
}
function timestamps(text: string) {
  const parts: Mention[] = []
  for (const match of text.matchAll(calendar)) {
    const [raw, yyyy, mm, sep, dd] = match
    const year = Number(yyyy || 0), month = Number(mm), day = Number(dd)
    // Abbreviated dotted and hyphenated numbers are often chapter numbers.
    if ((!year && sep !== '月' && sep !== '/') || (year && year < 1000) ||
      month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year || 2000, month, 0)).getUTCDate()) continue
    parts.push({ raw, at: match.index, year, month, day, time: '' })
  }
  for (const match of text.matchAll(clock)) {
    const [raw, hour, minute, second] = match
    const time = Number(hour) + ':' + minute + (second ? ':' + second : '')
    parts.push({ raw, at: match.index, year: 0, month: 0, day: 0, time })
  }
  const values: Mention[] = []
  for (const part of parts.sort((a, b) => a.at - b.at)) {
    const day = values.at(-1)
    if (part.time && day?.month && !day.time && clockGap(text.slice(day.at + day.raw.length, part.at))) {
      day.raw = text.slice(day.at, part.at + part.raw.length)
      day.time = part.time
    } else values.push(part)
  }
  return values
}
// The answer may omit seconds shown on the page, never add or change them.
const supports = (source: Stamp, claim: Stamp) =>
  (!claim.month || (source.month === claim.month && source.day === claim.day)) &&
  (!claim.year || claim.year === source.year) &&
  (!claim.time || claim.time === source.time || source.time.startsWith(claim.time + ':'))
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s|[*_“”「」《》]/g, '')
  .replace(/第(\d+)[章节]/g, '$1').replace(/[:：·,，。|]+$/, '')

// Match complete numeric components on either side of a title. For
// example, "Quiz 1" is not evidence for "Quiz 11", or vice versa.
function titlePosition(key: string, title: string) {
  let i = key.lastIndexOf(title)
  while (i >= 0) {
    const left = i > 0 && /^\d/.test(title) && /\d/.test(key[i - 1])
    const right = /\d$/.test(title) && /\d/.test(key[i + title.length] || '')
    if (!left && !right) return i
    if (!i) break
    i = key.lastIndexOf(title, i - 1)
  }
  return -1
}

type RecordDate = Stamp & { title: string; raw: string }

// Prefer the specific assignment over a shared course, regardless of
// column order. The source grid and the answer can use different orders.
function itemColumn(headers: string[]) {
  const labels = headers.map(normalize)
  for (const field of [
    /^(?:(?:作业|任务|测验|考试|测试|活动|练习)(?:名|名称|标题)?|(?:assignment|task|quiz|exam)(?:name|title)?)$/,
    /^(?:标题|名称|主题|事项|项目|项目名称|章节名称|title|name|item)$/,
    /^(?:课程(?:名|名称)?|course(?:name)?)$/,
  ]) {
    const index = labels.findIndex(label => field.test(label))
    if (index >= 0) return index
  }
  return -1
}

// Each cell must carry its own visible label. Do not attach another
// column's timestamp to a missing due date or an adjacent assignment.
function deadlineFields({ text }: { text: string }) {
  if (!text.includes(' | ')) return [text]
  const cells = text.split(' | ').flatMap(value => {
    const pair = /^([^：:]{1,60})[：:]\s*(.+)$/.exec(value)
    return pair ? [{ label: pair[1], value: pair[2] }] : []
  })
  const due = cells.filter(cell => deadlineLabel.test(cell.label))
  if (!due.length) return [text]
  const item = cells[itemColumn(cells.map(cell => cell.label))]
    ?? cells.find(cell => !deadlineLabel.test(cell.label) && !timestamps(cell.value).length && !/时间|日期|状态|操作|得分|成绩/.test(cell.label))
  return due.map(cell => [item?.value, cell.label + '：' + cell.value].filter(Boolean).join(' '))
}

// Only successful page reads in this turn can supply dates. Never treat a
// previous reply, finish summary, search argument or model-created note as proof.
export function createDeadlineReview(task = '') {
  // A request to look up a due date can also land on a page with no dates
  // at all. This fallback is only for unambiguous, text-only lookups.
  let lookup = deadlineLabel.test(task) && /查[询看]|核对|查一下|查下|看下|看一下|只看|几点|什么时候|何时|几号|哪天|\b(?:check|when|what|find)\b/i.test(task)
    && !timestamps(task).length && !/设置|安排|创建|修改|提醒|建议|计划|推算|推测/.test(task)
  let readPage = false
  const records: RecordDate[] = []
  const byTitle = new Map<string, RecordDate[]>()
  const numbered = new Map<string, [string, string]>()
  // Keep only the latest explicit value(s) for each named row on each
  // page. A partial search can update a row, never erase unseen siblings.
  const sources = new Map<string, { title: string; rows: RecordDate[] }>()
  // Quoted targets can be absent from the list altogether. Do not use the
  // only other item's date for a short answer to that specific question.
  const targets = Array.from(task.matchAll(/[「“《"]([^」”》"\n]{2,80})[」”》"]/g), m => normalize(m[1]))
  let requested: RecordDate[] | undefined
  function observe(name: string, result: string) {
    if (!PAGE_TOOLS.has(name)) {
      if (/^(?:browser_(?:site_|screenshot|eval|package_)|read_conversation_history|web_search)/.test(name)) lookup = false
      return
    }
    if (!lookup && !deadlineLabel.test(result)) return
    let data
    try { data = selectedObservation(JSON.parse(result)) } catch { return }
    if (lookup && usablePage(data) && typeof data.snapshot === 'string' && data.snapshot.trim()) readPage = true
    const tab = data?.observed_browser_id ?? (name === 'browser_find' ? data?.browser_id : undefined)
    const page = [tab, data?.url, data?.frameId]
    const updates = new Map<string, { title: string; rows: RecordDate[] }>()
    for (const text of pageExcerpts(data).flatMap(deadlineFields)) {
      const marker = deadlineLabel.exec(text)
      if (!marker) continue
      const after = text.slice(marker.index + marker[0].length)
      const unavailable = /未公布|未设置|暂无|待定|未显示|未指定|not (?:set|available)|^.{0,6}(?:—|--)\s*$/i.test(after)
      const before = text.slice(0, marker.index)
      const leading = timestamps(before).at(-1)
      const suffix = leading && /^\s*$/.test(before.slice(leading.at + leading.raw.length)) ? leading : undefined
      const following = timestamps(after)[0]
      const match = following && following.at <= 24 && !/发布|更新|开始|开放|公布于|updated|start/i.test(after.slice(0, following.at))
        ? following : suffix
      if (!match && !unavailable) continue
      const title = normalize(match && match === suffix ? before.slice(0, match.at) : before).replace(/的$/, '')
      const named = title.length >= 2 && title.length <= 100
      const key = JSON.stringify([...page, named ? title : text])
      if (!updates.has(key)) updates.set(key, { title: named ? title : '', rows: [] })
      if (!unavailable && match) updates.get(key)!.rows.push({ ...match, title })
    }
    if (!updates.size) return
    for (const [key, value] of updates) {
      if (sources.size < 512 || sources.has(key)) sources.set(key, value)
    }
    records.length = 0
    byTitle.clear()
    for (const { title, rows } of sources.values()) {
      if (title && !byTitle.has(title)) byTitle.set(title, [])
      for (const row of rows) {
        records.push(row)
        const known = byTitle.get(title)
        if (known && !known.some(old => supports(old, row) && supports(row, old))) known.push(row)
      }
    }
    // A row can include instructions between its name and the field. Use
    // the leading name only when it identifies exactly one source row.
    const aliases = new Map<string, RecordDate[] | null>()
    for (const [title, rows] of byTitle) {
      const label = title.split(/[:，,。|]/, 1)[0]
      if (label.length >= 2 && label !== title && !byTitle.has(label)) aliases.set(label, aliases.has(label) ? null : rows)
    }
    for (const [label, rows] of aliases) if (rows) byTitle.set(label, rows)
    numbered.clear()
    for (const title of byTitle.keys()) {
      const family = /^([\p{L}#-]*)\d+([\p{L}#-]*)$/u.exec(title)
      if (family && family[1].length + family[2].length >= 2) {
        numbered.set(family[1] + '/' + family[2], [family[1], family[2]])
      }
    }
    const mentioned = lookup ? subjects(task) : []
    requested = mentioned.length === 1 ? byTitle.get(mentioned[0]) ?? [] : undefined
    if (lookup && targets.length === 1 && byTitle.size && !deadlineLabel.test(targets[0])) {
      const tagged = [...byTitle.keys()].filter(title => titlePosition(title, targets[0]) >= 0)
      requested = byTitle.get(targets[0]) ?? (tagged.length === 1 ? byTitle.get(tagged[0]) : [])
    }
  }

  // Keep all non-overlapping names in a shared claim. In particular, item 2
  // must not match 12, and a longer title disambiguates an embedded label.
  function subjects(prefix: string) {
    const key = normalize(prefix)
    const matches: { title:string; start:number; end:number }[] = []
    for (const title of byTitle.keys()) {
      const start = titlePosition(key, title)
      if (start < 0) continue
      matches.push({ title, start, end:start + title.length })
    }
    // A reference to a missing member of an observed series (e.g. 2 vs
    // 12) is still a named claim. Never fall back to all available dates.
    for (const match of key.matchAll(/\d+/g)) {
      const end = match.index + match[0].length
      for (const [left, right] of numbered.values()) {
        const start = match.index - left.length
        if (start < 0 || !key.startsWith(left, start) || !key.startsWith(right, end)) continue
        const title = left + match[0] + right
        if (!byTitle.has(title)) matches.push({ title, start, end: end + right.length })
      }
    }
    return matches.filter(m => !matches.some(other => m !== other && other.start <= m.start && other.end >= m.end))
      .sort((a, b) => a.start - b.start).map(m => m.title)
  }

  function lineReader() {
    let section = false
    let table: { due: number; item: number } | undefined
    return (line: string) => {
      const cells = line.split(/(?<!\\)\|/)
      const offset = cells[0].trim() ? 0 : 1
      if (cells.length < 2) table = undefined
      else if (!/^[\s:|-]+$/.test(line) && !timestamps(line).length) {
        const headers = cells.slice(offset)
        const due = headers.findIndex(cell => deadlineLabel.test(cell))
        // A row with no date ("not announced") is still part of the table.
        const item = itemColumn(headers)
        if (due >= 0 && (!table || item >= 0)) table = { due, item }
      }
      const layout = table
      const identity = layout && layout.item >= 0 ? cells[layout.item + offset] : undefined
      if (!line.trim() || /^\s*#/.test(line)) section = false
      if (!line.includes('|') && !/\d/.test(line) && deadlineLabel.test(line) && /[:：]|^\s*#/.test(line)) section = true
      return (layout ? [line] : line.split(/(?<=[。！？；;])/)).map(sentence => {
        const claims = timestamps(sentence)
        const bareAnswer = lookup && claims.length === 1 &&
          /^[\s*_\-。.!！]*$/.test(sentence.replace(claims[0].raw, ''))
        let previous = 0, year = 0
        let out = '', series = false
        for (const claim of claims) {
          const prefix = sentence.slice(previous, claim.at)
          previous = claim.at + claim.raw.length
          const next = sentence.slice(previous, previous + 20)
          const column = layout ? sentence.slice(0, claim.at).split(/(?<!\\)\|/).length - 1 - offset : -1
          const item = layout ? identity ?? cells.find(cell => cell.trim()) ?? '' : prefix
          const names = subjects(item)
          const title = names.at(-1) || ''
          const named = title ? byTitle.get(title) ?? [] : identity?.trim() && byTitle.size ? [] : requested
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
          series = layout ? column === layout.due : continued || (!otherDate && Boolean(deadline || section || direct || bareAnswer))
          year = claim.year || (continued ? year : 0)
          const evidence = names.length > 1 ? names.map(name => byTitle.get(name) ?? []) : [named ?? records]
          let value = claim.raw
          if (series && !evidence.every(group => group.some(source => supports(source, { ...claim, year })))) {
            // Keep unrelated facts. Only quote a corrected value when one
            // explicitly named item has a single unambiguous source.
            if (names.length === 1 && named?.length === 1 && !continued && !/不是|并非|不含|排除|\bnot\b|、|[0-9]\s*[-~～至到]/i.test(prefix)) {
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

  const active = () => sources.size > 0 || (lookup && readPage)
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
