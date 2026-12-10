// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, type App } from 'vue'
const mocks = vi.hoisted(() => ({ history: vi.fn(), orders: vi.fn(), checkout: vi.fn(), login: vi.fn() }))
vi.mock('../../src/services/app/auth', async () => {
  const { ref } = await import('vue')
  return { authUser: ref({ id: 1, api_call_count: 100 }), authRevision: ref(0), isLoggedIn: ref(true),
    fetchAuthUser: vi.fn().mockResolvedValue({}), userDisplayName: () => '测试用户', openLoginDialog: mocks.login }
})
vi.mock('../../src/services/app/accountHistory', async importOriginal => ({ ...await importOriginal<any>(), getPointsHistory: mocks.history }))
vi.mock('../../src/services/app/recharge', () => ({ getRechargeOrders: mocks.orders, openRechargeCheckout: mocks.checkout, openRechargeDialog: vi.fn() }))
import Profile from '../../src/views/Profile.vue'
import { authRevision, authUser, isLoggedIn } from '../../src/services/app/auth'
import { consumedPoints } from '../../src/services/app/accountHistory'
import { offsetDays, usageDateKey } from '../../src/views/profile/usageDates'
let app: App, root: HTMLElement
const tick = async () => { await nextTick(); await Promise.resolve(); await nextTick() }
const usage = (id: string, status = 'completed') => ({ id, model: '模型-' + id, status, actual_nano_cny: 240000,
  nano_cny_per_question_call: 960000, charged_calls: 1, input_tokens: 300, output_tokens: 10, created_at: new Date().toISOString() })
beforeEach(() => {
  vi.clearAllMocks(); authUser.value = { id: 1, api_call_count: 100 } as any; isLoggedIn.value = true
  mocks.history.mockResolvedValue({ requests: [], next_cursor: '', shared_dorm_balance: false })
  mocks.orders.mockResolvedValue({ orders: [], next_cursor: '' })
  root = document.createElement('div'); document.body.append(root)
})
afterEach(() => { app?.unmount(); root.remove() })
function mount() { app = createApp(Profile); app.mount(root) }
function button(text: string) { return [...root.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === text)! }
it('汇总已结算积分并去重，明细按页展示且处理中标为待核对', async () => {
  const recorded = new Date()
  recorded.setHours(12, 0, 0, 0)
  const recent = Array.from({ length: 8 }, (_, index) => ({
    ...usage(String(index + 1)),
    created_at: new Date(recorded.getTime() - index * 60_000).toISOString(),
  }))
  const pending = { ...usage('9', 'uncertain'), created_at: new Date(recorded.getTime() - 8 * 60_000).toISOString() }
  mocks.history.mockResolvedValueOnce({ requests: recent, next_cursor: 'next', shared_dorm_balance: false })
    .mockResolvedValueOnce({ requests: [recent[0], pending], next_cursor: '', shared_dorm_balance: false })
  mount(); await tick()
  expect(mocks.history.mock.calls[1][1]).toBe('next')
  expect(root.querySelector('.chart-header')?.textContent).toContain('2 积分')
  expect(root.querySelectorAll('.model-legend li')).toHaveLength(8)
  expect(root.querySelectorAll('.calendar-day.level-4')).toHaveLength(1)
  expect(root.querySelectorAll('tbody tr')).toHaveLength(8)
  button('下一页').click(); await tick()
  expect(root.querySelectorAll('tbody tr')).toHaveLength(1)
  expect(root.querySelector('tbody tr')?.textContent).toContain('待核对')
  expect(root.querySelector('tbody tr')?.textContent).toContain('—')
  expect(button('下一页').disabled).toBe(true)
  button('上一页').click(); await tick()
  expect(root.querySelectorAll('tbody tr')).toHaveLength(8)
  expect(mocks.history).toHaveBeenCalledTimes(2)
})
it('自定义日期包含结束日、筛除区间外记录，并在跨过起始日时停止翻取', async () => {
  const selected = offsetDays(new Date(), -42)
  selected.setHours(23, 59, 59, 999)
  const included = { ...usage('区间内'), created_at: selected.toISOString() }
  const older = { ...usage('更早'), created_at: offsetDays(selected, -1).toISOString() }
  mocks.history.mockResolvedValueOnce({ requests: [usage('最近')], next_cursor: '', shared_dorm_balance: false })
    .mockResolvedValueOnce({ requests: [usage('最近'), included, older], next_cursor: 'older', shared_dorm_balance: false })
  mount(); await tick()
  for (const input of root.querySelectorAll<HTMLInputElement>('input[type="date"]')) {
    input.value = usageDateKey(selected)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await tick()
  button('应用').click(); await tick()
  expect(root.querySelectorAll('tbody tr')).toHaveLength(1)
  expect(root.querySelector('tbody tr')?.textContent).toContain('区间内')
  expect(root.querySelector('.model-legend')?.textContent).toContain('100%')
  expect(root.querySelector('.calendar-day.level-4')?.getAttribute('title')).toBe(`${usageDateKey(selected)} · 0.25 积分`)
  expect(mocks.history).toHaveBeenCalledTimes(2)
})
it('从个人中心查看订单并继续已有支付，不创建新订单', async () => {
  mocks.orders.mockResolvedValue({ orders: [{ out_trade_no: 'ZEDA' + 'a'.repeat(28), status: 'pending', product_name: '充值套餐', amount: 4.8,
    api_count: 2000, created_at: '2026-12-06T02:00:00Z', pay_link: 'synthetic-checkout' }], next_cursor: '' })
  mount(); await tick(); button('充值订单').click(); await tick()
  expect(mocks.orders.mock.calls[0].slice(1)).toEqual(['', 20]); expect(root.textContent).toContain('¥4.80')
  button('继续支付').click(); await tick(); expect(mocks.checkout).toHaveBeenCalledWith('synthetic-checkout')
})
it('切换账号中止旧请求并丢弃延迟结果', async () => {
  let done!: (value: any) => void
  mocks.history.mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  mount(); await tick(); const signal = mocks.history.mock.calls[0][0]
  authUser.value = { id: 2 } as any; authRevision.value++; await tick()
  done({ requests: [usage('旧账号')], shared_dorm_balance: false }); await tick()
  expect(signal.aborted).toBe(true); expect(root.textContent).not.toContain('旧账号')
})
it('退出登录清除记录，离开页面中止请求并解除刷新监听', async () => {
  mocks.history.mockResolvedValueOnce({ requests: [usage('1')], next_cursor: '', shared_dorm_balance: false })
  mount(); await tick(); expect(root.textContent).toContain('模型-1')
  isLoggedIn.value = false; await tick(); expect(root.textContent).not.toContain('模型-1')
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
