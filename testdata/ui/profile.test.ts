// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
const mocks = vi.hoisted(() => ({ history: vi.fn(), daily: vi.fn(), orders: vi.fn(), checkout: vi.fn(), login: vi.fn(), recharge: vi.fn(), logout: vi.fn() }))
vi.mock('../../src/services/app/auth', async () => {
  const { ref } = await import('vue')
  const isLoggedIn = ref(true)
  return { authUser: ref({ id: 1, api_call_count: 100 }), authRevision: ref(0), isLoggedIn,
    fetchAuthUser: vi.fn().mockResolvedValue({}), userDisplayName: () => '测试用户', openLoginDialog: mocks.login,
    logoutAuth: () => { mocks.logout(); isLoggedIn.value = false } }
})
vi.mock('../../src/services/app/accountHistory', async importOriginal => ({
  ...await importOriginal<any>(), getPointsHistory: mocks.history, getDailyPointsUsage: mocks.daily,
}))
vi.mock('../../src/services/app/recharge', () => ({ getRechargeOrders: mocks.orders, openRechargeCheckout: mocks.checkout, openRechargeDialog: mocks.recharge }))
import Profile from '../../src/views/Profile.vue'
import { authRevision, authUser, isLoggedIn } from '../../src/services/app/auth'
import { consumedPoints, formatCompactPoints } from '../../src/services/app/accountHistory'
import { offsetDays, usageDate, usageDateKey } from '../../src/views/profile/usageDates'
let app: App, root: HTMLElement
const tick = async () => { await nextTick(); await Promise.resolve(); await nextTick() }
const usage = (id: string, status = 'completed') => ({ id, model: '模型-' + id, status, actual_nano_cny: 240000,
  nano_cny_per_question_call: 960000, charged_calls: 1, input_tokens: 300, output_tokens: 10, created_at: new Date().toISOString() })
const emptyHistory = { requests: [], next_cursor: '', shared_dorm_balance: false, summary: { total_count: 0, by_model: {}, by_day: {} } }
beforeEach(() => {
  vi.clearAllMocks(); authUser.value = { id: 1, api_call_count: 100 } as any; isLoggedIn.value = true
  mocks.history.mockResolvedValue(emptyHistory)
  mocks.daily.mockResolvedValue({})
  mocks.orders.mockResolvedValue({ orders: [], next_cursor: '' })
  root = document.createElement('div'); document.body.append(root)
})
afterEach(() => { app?.unmount(); root.remove() })
function mount() { app = createApp(Profile); app.mount(root) }
function button(text: string) { return [...root.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === text)! }
function recordTab(value: 'usage' | 'orders') {
  return root.querySelector<HTMLInputElement>(`[aria-label="账户记录"] input[value="${value}"]`)!
}
function dateTrigger(label: string) { return root.querySelector<HTMLButtonElement>(`button[aria-label^="${label}，"]`)! }
async function chooseDate(label: string, date: string) {
  dateTrigger(label).click(); await tick()
  const calendar = document.querySelector(`[role="dialog"][aria-label="${label}"]`)!
  const previous = calendar.querySelector<HTMLButtonElement>('[aria-label="上一月"]')!
  const findDay = () => calendar.querySelector<HTMLButtonElement>(`[data-date="${date}"]`)
  for (let index = 0; index < 3 && !findDay() && !previous.disabled; index++) {
    previous.click(); await tick()
  }
  const day = findDay()!
  expect(day.disabled).toBe(false)
  day.click(); await tick()
}
it('积分和订单等待时显示骨架，返回数据后恢复明细', async () => {
  let finishUsage!: (value: unknown) => void
  let finishOrders!: (value: unknown) => void
  mocks.history.mockImplementationOnce(() => new Promise(resolve => { finishUsage = resolve }))
  mocks.orders.mockImplementationOnce(() => new Promise(resolve => { finishOrders = resolve }))
  mount(); await tick()
  expect(recordTab('usage').checked).toBe(true)
  expect(root.querySelector('.usage-chart')?.getAttribute('aria-busy')).toBe('true')
  expect(root.querySelector('.model-skeleton')).not.toBeNull()
  expect(root.querySelectorAll('.usage-table .profile-skeleton-rows tr')).toHaveLength(8)

  finishUsage({ ...emptyHistory, requests: [usage('积分记录')] }); await tick()
  expect(root.querySelector('.usage-chart')?.getAttribute('aria-busy')).toBe('false')
  expect(root.querySelector('.profile-skeleton')).toBeNull()
  expect(root.querySelector('.usage-table tbody')?.textContent).toContain('积分记录')

  recordTab('orders').click(); await tick()
  expect(recordTab('orders').checked).toBe(true)
  expect(recordTab('usage').checked).toBe(false)
  expect(root.querySelector('.usage-filters')).toBeNull()
  expect(root.querySelector('.profile-orders')?.getAttribute('aria-busy')).toBe('true')
  expect(root.querySelectorAll('.orders-table .profile-skeleton-rows tr')).toHaveLength(5)
  finishOrders({ orders: [] }); await tick()
  expect(root.querySelector('.profile-skeleton')).toBeNull()
  expect(root.textContent).toContain('还没有充值订单')
})
it('首屏只请求一页和汇总，向后翻页按需加载并保留汇总', async () => {
  const recorded = new Date()
  recorded.setHours(12, 0, 0, 0)
  const recent = Array.from({ length: 8 }, (_, index) => ({
    ...usage(String(index + 1)),
    created_at: new Date(recorded.getTime() - index * 60_000).toISOString(),
  }))
  const pending = { ...usage('9', 'uncertain'), created_at: new Date(recorded.getTime() - 8 * 60_000).toISOString() }
  const earlier = { ...usage('更早'), model: '较早的模型', actual_nano_cny: 480000, created_at: new Date(recorded.getTime() - 9 * 60_000).toISOString() }
  mocks.history.mockResolvedValueOnce({ ...emptyHistory, requests: recent, next_cursor: 'next', summary: {
    total_count: 10, by_model: { ...Object.fromEntries(recent.map(item => [item.model, .25])), '较早的模型': .5 },
    by_day: { [usageDateKey(recorded)]: 2.5 },
  } }).mockRejectedValueOnce(new Error('加载后续明细失败'))
    .mockResolvedValueOnce({ requests: [pending, earlier], next_cursor: '', shared_dorm_balance: false })
  mount(); await tick()
  expect(mocks.history).toHaveBeenCalledOnce()
  expect(mocks.history.mock.calls[0][1]).toMatchObject({ cursor: '', limit: 8 })
  expect(root.querySelector('.model-value')?.textContent).toBe('0.5 积分')
  expect(root.querySelectorAll('.model-legend li')).toHaveLength(9)
  expect(root.querySelectorAll('tbody tr')).toHaveLength(8)
  button('下一页').click(); await tick()
  expect(mocks.history.mock.calls[1][1]).toMatchObject({ cursor: 'next', limit: 8 })
  expect(root.querySelectorAll('tbody tr')).toHaveLength(8)
  expect(root.querySelectorAll('.model-legend li')).toHaveLength(9)
  button('重试').click(); await tick()
  expect(mocks.history.mock.calls[2][1]).toMatchObject({ cursor: 'next', limit: 8 })
  expect(root.querySelectorAll('tbody tr')).toHaveLength(2)
  expect(root.querySelector('tbody tr')?.textContent).toContain('待核对')
  expect(root.querySelector('tbody tr')?.textContent).toContain('—')
  expect(button('下一页').disabled).toBe(true)
  expect(root.querySelectorAll('.model-legend li')).toHaveLength(9)
  button('上一页').click(); await tick()
  expect(root.querySelectorAll('tbody tr')).toHaveLength(8)
  button('下一页').click(); await tick()
  expect(root.querySelectorAll('tbody tr')).toHaveLength(2)
  expect(mocks.history).toHaveBeenCalledTimes(3)
})
it('选择日期立即向接口发送本地日期边界，区间包含结束日', async () => {
  const selected = offsetDays(new Date(), -42)
  selected.setHours(23, 59, 59, 999)
  const included = { ...usage('区间内'), created_at: selected.toISOString() }
  const recent = usage('最近')
  mocks.history.mockResolvedValueOnce({ ...emptyHistory, requests: [recent] })
    .mockResolvedValueOnce({ ...emptyHistory, requests: [recent, included] })
    .mockResolvedValueOnce({ ...emptyHistory, requests: [included], summary: {
      total_count: 1, by_model: { [included.model]: .25 }, by_day: { [usageDateKey(selected)]: .25 },
    } })
  mount(); await tick()
  expect(button('应用')).toBeUndefined()
  await chooseDate('开始日期', usageDateKey(selected))
  expect(root.querySelectorAll('tbody tr')).toHaveLength(2)
  await chooseDate('结束日期', usageDateKey(selected))
  expect(root.querySelectorAll('tbody tr')).toHaveLength(1)
  expect(root.querySelector('tbody tr')?.textContent).toContain('区间内')
  expect(root.querySelector('.model-legend')?.textContent).toContain('100%')
  const expectedStart = usageDate(usageDateKey(selected))
  expect(mocks.history.mock.calls[2][1]).toMatchObject({ from: expectedStart, until: offsetDays(expectedStart, 1), cursor: '' })
  expect(mocks.history).toHaveBeenCalledTimes(3)
  expect(button('最近 30 天').getAttribute('aria-pressed')).toBe('false')
})
it('每日消耗固定按周显示最近 365 天，筛选和切换标签复用全年数据', async () => {
  const today = new Date()
  const start = usageDate(usageDateKey(offsetDays(today, -364)))
  const nextWeek = usageDateKey(offsetDays(start, 7))
  mocks.daily.mockResolvedValueOnce({ [nextWeek]: 2.5, [usageDateKey(today)]: 1.25 })
  mount(); await tick()
  const days = root.querySelectorAll<HTMLElement>('.heatmap-day')
  expect(days).toHaveLength(365)
  expect(days[0].dataset.date).toBe(usageDateKey(start))
  expect(days[364].dataset.date).toBe(usageDateKey(today))
  expect(mocks.daily.mock.calls[0][1]).toEqual({ from: start, until: offsetDays(usageDate(usageDateKey(today)), 1) })
  expect(days[0].style.gridRow).toBe(String((start.getDay() + 6) % 7 + 1))
  expect(days[7].style.gridRow).toBe(days[0].style.gridRow)
  expect(days[7].style.gridColumn).toBe('2')
  expect(root.querySelector('.heatmap-month')).not.toBeNull()
  days[0].focus()
  days[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await tick()
  expect(document.activeElement).toBe(days[7])
  expect(days[7].tabIndex).toBe(0)
  expect(document.querySelector('.heatmap-tooltip')?.textContent).toBe(`${nextWeek} · 2.5 积分`)
  button('最近 7 天').click(); await tick()
  expect(root.querySelectorAll('.heatmap-day')).toHaveLength(365)
  expect(days[7].getAttribute('aria-label')).toBe(`${nextWeek} · 2.5 积分`)
  button('每周').click(); await tick()
  expect(root.querySelectorAll('.heatmap-week').length).toBeGreaterThanOrEqual(53)
  expect(root.querySelector('.heatmap-week[aria-label$="2.5 积分"]')).not.toBeNull()
  button('累计总量').click(); await tick()
  expect(root.querySelector('.heatmap-line polyline')).not.toBeNull()
  expect([...root.querySelectorAll('.heatmap-week')].at(-1)?.getAttribute('aria-label')).toContain('3.75 积分')
  button('每天').click(); await tick()
  expect(root.querySelectorAll('.heatmap-day')).toHaveLength(365)
  recordTab('orders').click(); await tick()
  recordTab('usage').click(); await tick()
  expect(root.querySelectorAll('.heatmap-day')).toHaveLength(365)
  expect(mocks.daily).toHaveBeenCalledOnce()
})
it('日期选择器可用键盘移动和关闭，结束日期不会选到今天之后', async () => {
  mount(); await tick()
  const trigger = dateTrigger('结束日期')
  trigger.click(); await tick()
  const key = usageDateKey(new Date())
  const selected = document.activeElement as HTMLButtonElement
  expect(selected.dataset.date).toBe(key)
  selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await tick()
  expect(document.activeElement).toBe(selected)
  selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); await tick()
  expect((document.activeElement as HTMLButtonElement).dataset.date).toBe(usageDateKey(offsetDays(new Date(), -1)))
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await tick()
  expect(document.activeElement).toBe(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(mocks.history).toHaveBeenCalledOnce()
})
it('从个人中心查看订单并继续已有支付，不创建新订单', async () => {
  mocks.orders.mockResolvedValue({ orders: [{ out_trade_no: 'ZEDA' + 'a'.repeat(28), status: 'pending', product_name: '充值套餐', amount: 4.8,
    api_count: 2000, created_at: '2026-12-06T02:00:00Z', pay_link: 'synthetic-checkout' }], next_cursor: '' })
  mount(); await tick(); recordTab('orders').click(); await tick()
  expect(mocks.orders.mock.calls[0].slice(1)).toEqual(['', 20]); expect(root.textContent).toContain('¥4.80')
  button('继续支付').click(); await tick(); expect(mocks.checkout).toHaveBeenCalledWith('synthetic-checkout')
})
it('切换账号中止旧请求并丢弃延迟结果', async () => {
  let done!: (value: any) => void
  let finishOldHeatmap!: (value: Record<string, number>) => void
  mocks.history.mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  mocks.daily.mockImplementationOnce(() => new Promise(resolve => { finishOldHeatmap = resolve }))
  mount(); await tick()
  const signal = mocks.history.mock.calls[0][0], dailySignal = mocks.daily.mock.calls[0][0]
  authUser.value = { id: 2 } as any; authRevision.value++; await tick()
  done({ requests: [usage('旧账号')], shared_dorm_balance: false })
  finishOldHeatmap({ [usageDateKey(new Date())]: 123 }); await tick()
  expect(signal.aborted).toBe(true); expect(root.textContent).not.toContain('旧账号')
  expect(dailySignal.aborted).toBe(true)
  expect(root.querySelector('.heatmap-day.level-4')).toBeNull()
})
it('退出登录清除记录，离开页面中止请求并解除刷新监听', async () => {
  mocks.history.mockResolvedValueOnce({ ...emptyHistory, requests: [usage('1')] })
  mount(); await tick(); expect(root.textContent).toContain('模型-1')
  button('充值').click(); expect(mocks.recharge).toHaveBeenCalledOnce()
  button('退出登录').click(); await tick(); expect(mocks.logout).toHaveBeenCalledOnce()
  expect(root.textContent).not.toContain('模型-1')
  button('登录').click(); expect(mocks.login).toHaveBeenCalledOnce()
  app.unmount(); const count = mocks.history.mock.calls.length
  window.dispatchEvent(new Event('recharge-confirmed')); window.dispatchEvent(new Event('focus')); await tick()
  expect(mocks.history).toHaveBeenCalledTimes(count)
})
it('积分按请求发生时的换算比例显示，极小消耗不伪装为免费', () => {
  expect(consumedPoints(usage('1') as any)).toBe('0.25')
  expect(consumedPoints({ ...usage('1'), actual_nano_cny: 0, status: 'refunded' } as any)).toBe('0')
  expect(consumedPoints({ ...usage('1'), actual_nano_cny: 1, nano_cny_per_question_call: 10000000 } as any)).toBe('<0.000001')
  expect(consumedPoints({ ...usage('1'), nano_cny_per_question_call: Infinity } as any)).toBe('—')
})
it('个人中心用万和亿缩写积分，悬停保留原精度', async () => {
  authUser.value = { ...authUser.value!, api_call_count: 96862 }
  mocks.history.mockResolvedValueOnce({ ...emptyHistory, summary: { ...emptyHistory.summary, by_model: { '示例模型': 123000000 } } })
  mount(); await tick()
  const balance = root.querySelector('.profile-points strong')
  expect(balance?.previousElementSibling?.textContent).toBe('积分余额')
  expect(balance?.textContent).toBe('9.69万')
  expect(balance?.getAttribute('title')).toBe('96,862 积分')
  const modelValue = root.querySelector('.model-value')
  expect(modelValue?.textContent).toBe('1.23 亿积分')
  expect(modelValue?.getAttribute('title')).toBe('123,000,000 积分')
  expect(formatCompactPoints(793.771183)).toBe('793.77')
  expect(formatCompactPoints(0.226875)).toBe('0.226875')
  expect(formatCompactPoints(0.0000001)).toBe('<0.000001')
})
it('按模型切换 Token 后用独立的汇总重新排序和计算占比', async () => {
  mocks.history.mockResolvedValueOnce({ ...emptyHistory, summary: {
    ...emptyHistory.summary, by_model: { Alpha: 30, Beta: 10 }, tokens_by_model: { Alpha: 1000, Beta: 9000, Gamma: 10000 },
  } })
  mount(); await tick()
  const firstRow = () => root.querySelector('.model-legend li')!
  expect(firstRow().querySelector('.model-name')?.textContent).toBe('Alpha')
  expect(firstRow().querySelector('.model-share')?.textContent).toBe('75%')
  const tokenToggle = root.querySelector<HTMLButtonElement>('button[aria-label="Token"]')!
  const pointsToggle = root.querySelector<HTMLButtonElement>('button[aria-label="积分"]')!
  expect(pointsToggle.querySelector('svg')).not.toBeNull()
  expect(tokenToggle.querySelector('svg rect')).not.toBeNull()
  expect(pointsToggle.getAttribute('aria-pressed')).toBe('true')
  tokenToggle.click(); await tick()
  expect(tokenToggle.getAttribute('aria-pressed')).toBe('true')
  expect(firstRow().querySelector('.model-name')?.textContent).toBe('Gamma')
  expect(firstRow().querySelector('.model-value')?.textContent).toBe('1 万 Token')
  expect(firstRow().querySelector('.model-value')?.getAttribute('title')).toBe('10,000 Token')
  expect(firstRow().querySelector('.model-share')?.textContent).toBe('50%')
  expect(firstRow().querySelector<HTMLElement>('.model-track span')?.style.width).toBe('50%')
  pointsToggle.click(); await tick()
  expect(firstRow().querySelector('.model-name')?.textContent).toBe('Alpha')
  expect(mocks.history).toHaveBeenCalledOnce()
})
