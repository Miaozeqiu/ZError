// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
const state = vi.hoisted(() => ({ user: null as any, revision: null as any, loggedIn: null as any,
  catalog: vi.fn(), orders: vi.fn(), order: vi.fn(), create: vi.fn(), open: vi.fn(), refresh: vi.fn(), close: vi.fn() }))
vi.mock('../../src/services/app/auth', async () => {
  const { ref } = await import('vue')
  state.user = ref({ id: 1 }); state.revision = ref(0); state.loggedIn = ref(true)
  return { authUser: state.user, authRevision: state.revision, isLoggedIn: state.loggedIn, fetchAuthUser: state.refresh }
})
vi.mock('../../src/services/app/recharge', () => ({
  getRechargeCatalog: state.catalog, getRechargeOrders: state.orders, getRechargeOrder: state.order,
  createRechargeOrder: state.create, openRechargeCheckout: state.open,
}))
import RechargeDialog from '../../src/components/ui/RechargeDialog.vue'

let app: App, root: HTMLElement
const pending = { out_trade_no: 'ZEDA' + 'a'.repeat(28), status: 'pending', product_name: '2000', amount: 4.8, api_count: 2000,
  pay_link: 'https://backend.zerrorai.com/api/payment/desktop/checkout/ZEDA' + 'a'.repeat(28) }
async function flush() { for (let i = 0; i < 5; i++) { await Promise.resolve(); await nextTick() } }
async function mount() { app = createApp({ render: () => h(RechargeDialog, { onClose: state.close }) }); app.mount(root); await flush() }
const button = () => document.querySelector<HTMLButtonElement>('.recharge-footer .btn-confirm')!
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks()
  state.user.value = { id: 1 }; state.revision.value = 0; state.loggedIn.value = true
  state.catalog.mockResolvedValue({ products: [{ id: 'standard', name: '2000', price: 4.8, api_count: 2000 }],
    payment_methods: [{ type: 'alipay', label: '支付宝' }] })
  state.orders.mockResolvedValue({ orders: [] }); state.order.mockResolvedValue(pending)
  state.create.mockResolvedValue(pending); state.open.mockResolvedValue(undefined)
  state.refresh.mockResolvedValue({ id: 1 })
  root = document.createElement('div'); document.body.append(root)
})
afterEach(() => { app?.unmount(); root.remove(); vi.useRealTimers() })

it('按积分升序展示并保留默认档位，切换后应付金额和下单选项一致', async () => {
  state.user.value = { id: 1, api_call_count: 8452.25 }
  state.catalog.mockResolvedValue({
    products: [{ id: 'large', price: 48, api_count: 50000 }, { id: 'standard', price: 4.8, api_count: 2000 }],
    payment_methods: [{ type: 'wxpay', label: '微信支付' }, { type: 'alipay', label: '支付宝' }],
  })
  await mount()
  const products = Array.from(document.querySelectorAll<HTMLButtonElement>('.recharge-product'))
  const methods = document.querySelectorAll<HTMLButtonElement>('.recharge-method')
  const total = () => document.querySelector('.recharge-total strong')?.textContent
  expect(document.querySelector('.recharge-balance')?.textContent).toContain('8,452.25')
  expect(products.map(item => item.querySelector('strong')?.textContent)).toEqual(['2,000', '50,000'])
  expect(products[1].getAttribute('aria-pressed')).toBe('true')
  expect(total()).toBe('¥48.00')
  products[0].click(); methods[1].click(); await flush()
  expect(products[0].getAttribute('aria-pressed')).toBe('true')
  expect(methods[1].getAttribute('aria-pressed')).toBe('true')
  expect(total()).toBe('¥4.80')
  button().click(); await flush()
  expect(state.create).toHaveBeenCalledWith('standard', 'alipay', expect.any(AbortSignal))
  expect(document.querySelector('.recharge-total')).toBeNull()
})

it('连续点击和打开收银台失败后的重试不会重复创建订单', async () => {
  let resolve!: (value: any) => void
  state.create.mockImplementation(() => new Promise(done => { resolve = done }))
  state.open.mockRejectedValueOnce(new Error('打开失败')).mockResolvedValueOnce(undefined)
  await mount()
  button().click(); button().click(); await flush()
  expect(state.create).toHaveBeenCalledOnce()
  expect(state.create).toHaveBeenCalledWith('standard', 'alipay', expect.any(AbortSignal))
  resolve(pending); await flush()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('打开失败')
  button().click(); await flush()
  expect(state.create).toHaveBeenCalledOnce()
  expect(state.open).toHaveBeenCalledTimes(2)
})

it('只有服务器确认已付款后才刷新积分，并停止轮询', async () => {
  state.order.mockResolvedValue({ ...pending, status: 'paid', pay_link: '' })
  await mount(); button().click(); await flush()
  expect(state.refresh).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(5000); await flush()
  expect(state.refresh).toHaveBeenCalledOnce()
  expect(document.querySelector('.recharge-result')?.textContent).toContain('充值成功')
  await vi.advanceTimersByTimeAsync(20000)
  expect(state.order).toHaveBeenCalledOnce()
})

it('重新打开弹窗恢复未支付订单，不重新下单', async () => {
  state.orders.mockResolvedValue({ orders: [pending] })
  await mount()
  expect(document.querySelector('.recharge-result')?.textContent).toContain('等待支付')
  button().click(); await flush()
  expect(state.open).toHaveBeenCalledWith(pending.pay_link)
  expect(state.create).not.toHaveBeenCalled()
})

it('退出或更换账号时取消请求，迟到订单不会打开支付或刷新新账号', async () => {
  let resolve!: (value: any) => void
  state.create.mockImplementation(() => new Promise(done => { resolve = done }))
  await mount(); button().click(); await flush()
  const signal = state.create.mock.calls[0][2]
  state.user.value = { id: 2 }; state.revision.value++; await flush()
  expect(state.close).toHaveBeenCalled()
  expect(signal.aborted).toBe(true)
  resolve(pending); await flush(); await vi.advanceTimersByTimeAsync(10000)
  expect(state.open).not.toHaveBeenCalled()
  expect(state.order).not.toHaveBeenCalled()
  expect(state.refresh).not.toHaveBeenCalled()
})

it('关闭弹窗清除轮询与窗口焦点监听', async () => {
  await mount(); button().click(); await flush()
  app.unmount(); await flush()
  window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(20000)
  expect(state.order).not.toHaveBeenCalled()
})

it('软件通道关闭时不能下单，也不提供题库网站的支付回退', async () => {
  state.catalog.mockResolvedValue({ products: [{ id: 'standard', price: 4.8, api_count: 2000 }], payment_methods: [] })
  await mount()
  expect(document.querySelector('.recharge-empty')?.textContent).toContain('暂未开放')
  expect(button().disabled).toBe(true)
  button().click(); await flush()
  expect(state.create).not.toHaveBeenCalled()
})
