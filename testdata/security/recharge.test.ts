// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ json: vi.fn(), open: vi.fn() }))
vi.mock('../../src/services/app/remoteHttp', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/app/remoteHttp')>(),
  remoteJson: state.json,
}))
vi.mock('../../src/services/app/environmentDetector', () => ({ environmentDetector: { isTauriEnvironment: () => true } }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: state.open }))
import { createRechargeOrder, getRechargeCatalog, openRechargeCheckout } from '../../src/services/app/recharge'
beforeEach(() => { vi.clearAllMocks(); state.json.mockResolvedValue({ success: true, data: {} }) })

it('下单只提交套餐与支付类型，公开套餐查询不发送账户凭据', async () => {
  const controller = new AbortController()
  await createRechargeOrder('standard', 'alipay', controller.signal)
  expect(state.json.mock.calls[0][0]).toBe('https://backend.zerrorai.com/api/payment/desktop/create-order')
  expect(JSON.parse(state.json.mock.calls[0][1].body)).toEqual({ product_id: 'standard', type: 'alipay' })
  await getRechargeCatalog(controller.signal)
  expect(state.json.mock.calls[1][0]).toBe('https://backend.zerrorai.com/api/payment/desktop/products')
  expect(state.json.mock.calls[1][2]).toBe(false)
})

it('支付链接限定为服务器自己的软件收银台，不打开任意外链或携带凭据的地址', async () => {
  const url = 'https://backend.zerrorai.com/api/payment/desktop/checkout/ZEDA' + 'a'.repeat(28)
  for (const invalid of [url.replace('backend.zerrorai.com', 'evil.test'), url + '?token=synthetic-secret',
    url.replace('https://', 'https://user:secret@'), 'javascript:alert(1)', url.replace('/desktop/', '/website/')]) {
    await expect(openRechargeCheckout(invalid)).rejects.toThrow()
  }
  expect(state.open).not.toHaveBeenCalled()
  await openRechargeCheckout(url)
  expect(state.open).toHaveBeenCalledWith(url)
})
