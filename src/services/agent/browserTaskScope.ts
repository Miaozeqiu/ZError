import { requestedHomeworkQuestionRange } from './homeworkQuestionRange'

export type BrowserTaskIntent = 'play' | 'homework' | 'unknown'

export type TaskMemory = {
  intent: BrowserTaskIntent
  focus?: string
  targets?: string[]
}

// A title is data. Its words and version numbers do not describe what to do.
// For unquoted names only take the span between an action and a task noun.
const lead = /^(?:你|您|请|帮我|帮忙|给我|先|再|继续|接着|只|仅|\s)*(?:把|查看|查询|查|改看|看|完成|进入|打开|播放|做|刷完|切换到|换到)(?:一下|下)?\s*/
const taskNoun = '作业|章节|小节|播放任务|视频|测验'
const section = '\\d{1,2}(?:\\.\\d{1,2}){1,3}'
const namedTask = new RegExp('的\\s*(?:' + taskNoun + ')')
const adjacentTask = new RegExp(taskNoun)
const afterQuote = new RegExp('^\\s*(?:的\\s*)?(?:课程|' + taskNoun + '|第?\\s*' + section + ')')
const trailingSections = new RegExp('(?:第\\s*)?' + section + '(?:\\s*[、和及至到-]\\s*' + section + ')*(?:\\s*节)?$')
const generic = /^(?:整门|整个|全部|所有|当前|这门|那门|这|该|本|我的|未完成|剩余)?(?:课程|课)?$/

function unquotedFocus(clause: string) {
  const action = clause.match(lead)
  if (!action) return
  const rest = clause.slice(action[0].length)
  const boundary = rest.match(namedTask) ?? rest.match(adjacentTask)
  if (!boundary && !/课程$/.test(rest)) return
  const name = rest.slice(0, boundary?.index).trim().replace(trailingSections, '').trim().replace(/的$/, '').trim()
  if (name.length < 2 || name.length > 80 || generic.test(name) || /多少|哪些|有没有|是否/.test(name)) return
  return { name, start: action[0].length }
}

function taskParts(text: string) {
  const names = new Set<string>()
  const raw = String(text || '')
  const body = raw.replace(/《[^《》\n]{1,80}》|「[^「」\n]{1,80}」|“[^“”\n]{1,80}”/g, (title, index) => {
    // Quotes around a button label are not a change of subject.
    if (title.startsWith('《') || afterQuote.test(raw.slice(index + title.length))) names.add(title.slice(1, -1).trim())
    return ' '
  })
  const actions = names.size ? body : body.replace(/[^，,。；;！？!?\n]+/g, clause => {
    const match = unquotedFocus(clause)
    if (!match) return clause
    names.add(match.name)
    return clause.slice(0, match.start) + ' ' + clause.slice(match.start + match.name.length)
  })
  const switched = /(?:^|[，,。；;\s]|继续|接着|请)(?:换|切换)(?:到|成)?(?:一|另|另一|另外一)?门课/.test(actions)
  return { actions, focus: names.size === 1 ? [...names][0] : undefined, multiple: names.size > 1, switched }
}

export const focusFromText = (text: string) => taskParts(text).focus
export const intentFromText = (text: string) => intentFromActions(taskParts(text).actions)

function intentFromActions(raw: string): BrowserTaskIntent {
  // Remove only a negated task phrase, never the rest of an unpunctuated sentence.
  const taskWord = '(?:播放视频|看视频|播放|刷课|视频|作业|答题|作答|题目|测验|测试|问答|论坛|讨论区)'
  const negative = new RegExp('(?:不要|不用|无需|暂不|不必|禁止|别|不做|跳过)(?:再|去|做|进行|操作|完成|处理|任何|这些|的)*' + taskWord + '(?:[和与及、/ ]+' + taskWord + ')*', 'g')
  const active = raw.replace(/(?:不要|别|不能)跳过/g, '需要完成').replace(negative, '')
  const play = /播放|刷课|刷完|看课|章节|视频|播完|看完这(?:节|门)/.test(active)
  const homework = /作业|答题|作答/.test(active) || (/测验|(?:课程|随堂|单元)测试/.test(active) && !play)
    || Boolean(requestedHomeworkQuestionRange(active))
  if (play && !homework) return 'play'
  if (homework && !play) return 'homework'
  return 'unknown'
}

function wholeCourse(text: string) {
  const scope = text.replace(/(?:不要|不用|无需|不必|不做|不要求|不是|别)(?:再|继续|完成|执行|播放|刷|做)*(?:整门(?:课程|课)?|整个课程|全课程|所有章节|全部章节)/g, '')
  return /整门|整个课程|全课程|(?:全部|所有)(?:的|未完成的?)?(?:课程|章节|小节)|(?:课程|课).{0,8}(?:全部|所有)(?:任务|章节)/.test(scope)
}

const chapterNumber = new RegExp('(?<![\\dA-Za-z.])' + section + '(?![\\dA-Za-z.]|\\s*(?:分|秒|版本|倍|%|％|元|小时))', 'g')

/** Conservative explicit scope, never inferred from an Agent's todo/summary. */
function chapterTargets(text: string, previous: readonly string[] = []): string[] {
  const targets = new Set<string>()
  const excluded = new Set<string>()
  for (const match of text.matchAll(chapterNumber)) {
    const before = text.slice(Math.max(0, match.index - 16), match.index)
    if (/版本(?:号|是|为)?\s*$/.test(before)) continue
    const skip = /(?:(?:别|不|不要|不用)(?:看|做|处理)|跳过|排除)\s*第?\s*$/.test(before)
    if (skip) excluded.add(match[0])
    else targets.add(match[0])
    if (targets.size + excluded.size > 32) return []
  }
  // An exclusion on its own narrows the previous selection. Never reinstate
  // a chapter the user just removed merely because no new chapter was named.
  return [...(targets.size ? targets : previous)].filter(id => !excluded.has(id))
}

export const isWholeCourseScope = (text: string) => wholeCourse(taskParts(text).actions)
export const specifiedChapterTargets = (text: string) => {
  const { actions, multiple } = taskParts(text)
  return multiple || wholeCourse(actions) ? [] : chapterTargets(actions)
}

export function updateTask(prev: TaskMemory | undefined, text: string): TaskMemory {
  const { actions, focus, multiple, switched } = taskParts(text)
  const prior = multiple || switched || (focus && focus !== prev?.focus) ? undefined : prev
  const intent = intentFromActions(actions)
  const current = intent === 'unknown' ? prior?.intent || 'unknown' : intent
  const clear = multiple || current === 'unknown' || wholeCourse(actions)
  return {
    intent: current,
    focus: focus || prior?.focus,
    targets: clear ? [] : chapterTargets(actions, prior?.targets),
  }
}

export type GoalInput = { content: string }

export const replayTask = (history: readonly GoalInput[]) =>
  history.reduce<TaskMemory | undefined>((state, row) => updateTask(state, row.content), undefined)

/** Show the model the same scope that survived replay, including corrections
 * made before compaction. This is a hint, never an action authorization. */
export function recoveryScope(history: readonly GoalInput[]) {
  if (history.length < 2) return ''
  const task = replayTask(history)
  if (!task || task.intent === 'unknown' || !task.targets?.length) return ''
  // Different records may share a section number. Keep the user's own
  // subject together with the latest selection, even after a correction.
  const subject = task.focus ? `对象名称为 ${JSON.stringify(task.focus)}，按名称和小节同时匹配同一条记录。` : ''
  return `本轮目标小节为 ${task.targets.join('、')}。${subject}除非用户要求对照或追加，只处理和汇报目标结果，不列其他对象或旧范围的数据。`
}
