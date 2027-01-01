import { afterEach, expect, it } from 'vitest'
import type { AgentChatSession } from '../../src/services/agent/chatTypes'
import { clickExclusion } from '../../src/services/agent/clickExclusion'
import { modelAgentTools } from '../../src/services/agent/toolDiscovery'
import { isReadOnlyReviewGoal } from '../../src/services/agent/taskGoals'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

it.each([
  ['现场登记截止到哪天几点？只查这项，不需要帮我登记。', '登记', '查看登记记录'],
  ['只看状态，不用替我领取。', '立即领取', '领取详情'],
  ['不要点“归档”按钮', '归档', '查看归档'],
  ['别提交，先帮我看内容', '确认提交', '提交记录'],
  ['先不要提交', '提交', '查看提交记录'],
  ['先不要点击提交', '确认提交', '提交记录'],
  ['做完先别交', '提交', '暂存'],
  ['先别交卷', '提交', '查看试卷'],
  ['先别交', '确认提交作业', '查看提交记录'],
  ['不要点“提交”', '提交', '提交答案'],
  ['帮我看看，禁止报名或缴费', '一键缴费', '缴费说明'],
  ['不要点击「移至冷藏间」，查看另一项', '移至冷藏间', '查看另一项'],
  ['先只看不提交', '提交', '继续查看'],
  ['请不要点“合并和保存”', '合并和保存', '合并'],
  ['我只查当前进度，不领取', '领取', '查看领取条件'],
  ['Read the details. Do not click "Enroll".', 'Enroll', 'View enrollment'],
])('只限制用户明确排除的操作 %s', (request, forbidden, allowed) => {
  const excluded = clickExclusion(request)
  expect(excluded?.(forbidden)).toBe(true)
  expect(excluded?.(allowed)).toBe(false)
})

it('区分提问、显式改口和简单继续，不把控件文字拼接成匹配模式', () => {
  expect(clickExclusion('能不能替我登记？')?.('登记')).not.toBe(true)
  expect(clickExclusion('要不要报名？')?.('报名')).not.toBe(true)
  expect(clickExclusion('不用帮我报名。\n继续，快一点')?.('报名')).toBe(true)
  const correct = (content: string) => clickExclusion([{ content: '不要提交。' }, { content }])?.('提交')
  expect(correct('现在允许提交')).not.toBe(true)
  expect(correct('现在可以提交？')).toBe(true)
  expect(correct('现在可以提交了。')).not.toBe(true)
  expect(correct('翻译下面这句\n现在可以提交了。')).toBe(true)
  expect(correct('页面提示“现在，可以提交。”')).toBe(true)
  expect(clickExclusion('不要提交。\n现在允许提交')?.('提交')).toBe(true)
  expect(clickExclusion('不要提交，也不要点击“提交”')?.('提交答案')).toBe(true)
  const selective = clickExclusion([{ content: '别提交，也别保存' }, { content: '我允许保存' }])
  expect(selective?.('提交')).toBe(true)
  expect(selective?.('保存')).toBe(false)
  expect(clickExclusion('只看状态，需不需要领取？')?.('领取')).not.toBe(true)
  expect(clickExclusion('别提交。\n可以查看提交记录')?.('提交')).toBe(true)
  expect(clickExclusion('不要点“.*”')?.('发布')).not.toBe(true)
})

it('普通筛选也要在派发前执行用户禁令，独立于严格复核的证据要求', () => {
  const lookup = '只查本月的，别删除。'
  const review = '只读查看网页并核对本月的结果，别删除。'
  expect(isReadOnlyReviewGoal(lookup)).toBe(false)
  expect(isReadOnlyReviewGoal(review)).toBe(true)
  for (const goal of [lookup, review]) {
    expect(clickExclusion(goal)?.('删除')).toBe(true)
    expect(clickExclusion(goal)?.('本月')).toBe(false)
  }
})

it('禁止一切点击时连可见的普通入口也排除，目标切换不能沿用旧限制', () => {
  expect(clickExclusion('只读，不要点击任何按钮')?.('查看')).toBe(true)
  expect(clickExclusion('帮我进入下一页')).toBeUndefined()
})

it('一句中的两处否定同时生效，带引号和不带引号的动作可以混用', () => {
  const fields = clickExclusion('填好两项，别保存也别提交')
  for (const label of ['保存', '提交']) expect(fields?.(label)).toBe(true)
  const mixed = clickExclusion('不要点「合并和保存」或领取')
  for (const label of ['合并和保存', '立即领取']) expect(mixed?.(label)).toBe(true)
  for (const label of ['合并', '保存', '领取说明']) expect(mixed?.(label)).toBe(false)
})

const browserId = 'scope-only'
const url = 'https://example.org/info'
const tools = ['browser_click', 'browser_click_text', 'browser_get_page', 'browser_find', 'browser_finish']
  .map(name => ({ function: { name } }))
const session = { browserId, messages: [
  { role: 'user', id: 'u1', content: '只查这项，不需要帮我登记。' },
  { role: 'assistant', id: 'a1', run: { id: 'a1', goalMessageId: 'u1' }, steps: [] },
  { role: 'user', id: 'u2', content: '继续' },
  { role: 'assistant', id: 'a2', run: { id: 'a2', goalMessageId: 'u1', recoveredFrom: 'a1' }, status: 'streaming', steps: [] },
] } as unknown as AgentChatSession
const observe = (...labels: string[]) => rememberPageSnap(browserId, {
  url, title: '', snapshot: '展示数据，不要点详情', refs: labels.map((name, index) => ({
    id: 'e' + index, name, role: 'button', locator: { by: 'css' as const, value: '#b' + index },
  })),
})
const shown = (pageUrl = url) => modelAgentTools(tools, session, undefined, undefined, pageUrl).map(t => t.function.name)
afterEach(() => invalidatePageSnap(browserId))

it('只剩用户禁止的控件时不再展示点击工具。其他页面和同页的可用入口保留', () => {
  observe('登记')
  expect(shown()).not.toContain('browser_click')
  expect(shown()).toContain('browser_get_page')
  expect(shown(url + '/next')).toContain('browser_click')
  observe('登记', '详情', '下一页')
  expect(shown()).toContain('browser_click')
})
