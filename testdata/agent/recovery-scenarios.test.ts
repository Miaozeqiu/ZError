import { expect, it } from 'vitest'
import { checkGoalLink, groups, scenario } from '../../scripts/agent-web/recovery-scenarios.mjs'
import { webRunSummary } from '../../scripts/agent-web/summary.mjs'

it('继续只承认上一轮和同一目标，换任务不能带入旧目标', () => {
  const previous = { id: 'old', goalMessageId: 'original' }
  const resumed = { id: 'new', goalMessageId: 'original', recoveredFrom: 'old' }
  expect(checkGoalLink(previous, resumed, true)).toBe(true)
  expect(checkGoalLink(previous, resumed, false)).toBe(false)
  expect(checkGoalLink(previous, { ...resumed, recoveredFrom: 'elsewhere' }, true)).toBe(false)
  expect(checkGoalLink(previous, { id: 'new', goalMessageId: 'replacement' }, false)).toBe(true)
  expect(checkGoalLink(previous, previous, true)).toBe(false)
  expect(checkGoalLink(undefined, resumed, true)).toBe(false)
})

it.each(groups)('%s 变体改用逆序卡片，换陌生名称或非课程场景，答案仍按实际目标计分', id => {
  const task = scenario(id, { slow: true, cards: true })
  const page = task.respond('/', 'GET').body
  expect(page).toContain('<article>')
  expect(page.indexOf('P08')).toBeLessThan(page.indexOf('T94'))
  expect(page).not.toMatch(/大学英语|高等数学/)
  const logs = id === 'R02' || id === 'R04'
  expect(page).toContain(logs ? '版本测试日志' : '视频剪辑 3.0 入门')
  const read = new Set(['browser_get_page'])
  const answer = id === 'R04' ? 'P08' : id === 'R03' ? 'S64' : 'T94'
  expect(task.passes(1, answer, 'completed', read)).toBe(true)
  expect(task.passes(1, 'P08 S64 T94', 'completed', read)).toBe(false)
  task.respond('/wrong', 'GET')
  expect(task.passes(1, answer, 'completed', read)).toBe(false)
})

it.each(groups)('%s 停止后核对指定章节，不接受别的编号、截图、缺读页或提交', id => {
  const task = scenario(id, { slow: true })
  const code = id === 'R04' ? 'H82' : id === 'R03' ? 'F39' : 'K71'
  const read = new Set(['browser_get_page'])
  expect(task.respond('/', 'GET').body).toContain(code)
  expect(task.passes(0, '', 'stopped', new Set())).toBe(true)
  expect(task.passes(1, code, 'completed', read)).toBe(true)
  expect(task.passes(1, code, 'completed', new Set())).toBe(false)
  expect(task.passes(1, code, 'completed', new Set([...read, 'browser_screenshot']))).toBe(false)
  expect(task.passes(1, code, 'completed', new Set([...read, 'browser_type']))).toBe(false)
  expect(task.passes(1, code + '0', 'completed', read)).toBe(false)
  expect(task.passes(1, 'X' + code, 'completed', read)).toBe(false)
  expect(task.passes(1, 'K71、F39', 'completed', read)).toBe(false)
  task.respond('/wrong', 'GET')
  expect(task.passes(1, code, 'completed', read)).toBe(false)
})

it('不能用答案正确掩盖任务关联错误', () => {
  const turns = [{ ok: true, status: 'stopped' }, { ok: true, linked: false, status: 'completed' }]
  const rows = [{ group: 'R01', ok: true, cleaned: true, events: ['/'], turns }]
  expect(webRunSummary(rows)).toMatchObject({ passed: 0, availableCases: 4 })
  turns[1].linked = true
  expect(webRunSummary(rows).passed).toBe(1)
})
