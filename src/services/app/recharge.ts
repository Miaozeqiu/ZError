import { AUTH_API_BASE, remoteJson } from './remoteHttp'
import { environmentDetector } from './environmentDetector'

export type RechargeMethod = 'wxpay' | 'alipay'
export interface RechargeProduct { id: string; name: string; price: number; api_count: number }
export interface RechargeOrder {
  out_trade_no: string
  status: 'pending' | 'paid' | 'refunded' | 'failed' | 'expired'
  product_name: string
  amount: number
  api_count: number
  pay_link: string
  created_at?: string | null
}
export interface RechargeCatalog {
  products: RechargeProduct[]
  payment_methods: { type: RechargeMethod; label: string }[]
}
const base = `${AUTH_API_BASE}/api/payment/desktop`

async function request<T>(path: string, signal: AbortSignal, body?: unknown, withAuth = true): Promise<T> {
  const response = await remoteJson<{ success: boolean; data: T; error?: string }>(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  }, withAuth)
  if (!response.success || !response.data) throw new Error(response.error || '获取充值信息失败')
  return response.data
}

export const getRechargeCatalog = (signal: AbortSignal) => request<RechargeCatalog>('/products', signal, undefined, false)
export const getRechargeOrders = (signal: AbortSignal, cursor = '', limit = 10) =>
  request<{ orders: RechargeOrder[]; next_cursor?: string }>(`/orders?limit=${limit}${cursor ? `&before_id=${encodeURIComponent(cursor)}` : ''}`, signal)
export const getRechargeOrder = (number: string, signal: AbortSignal) => request<RechargeOrder>(`/orders/${encodeURIComponent(number)}`, signal)
export const createRechargeOrder = (productId: string, type: RechargeMethod, signal: AbortSignal) =>
  request<RechargeOrder>('/create-order', signal, { product_id: productId, type })

export async function openRechargeCheckout(raw: string) {
  const url = new URL(raw)
  // 只打开本系统生成的收银台，不把登录凭据或任意外链交给支付平台。
  if (url.origin !== new URL(AUTH_API_BASE).origin || !/^\/api\/payment\/desktop\/checkout\/ZED[WA][a-f0-9]{28}$/.test(url.pathname)
    || url.search || url.hash || url.username || url.password) throw new Error('充值支付地址无效')
  if (environmentDetector.isTauriEnvironment()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener')
    await openUrl(url.href)
  } else {
    const tab = window.open(url.href, '_blank')
    if (!tab) throw new Error('浏览器未能打开支付页面，请重试')
    tab.opener = null
  }
}

export const openRechargeDialog = () => window.dispatchEvent(new Event('open-recharge'))
