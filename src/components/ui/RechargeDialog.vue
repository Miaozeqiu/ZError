<template>
  <Teleport to="body">
    <div class="dialog-overlay dialog-overlay--vue" @click.self="emit('close')">
      <section class="dialog-panel model-config-panel recharge-panel" role="dialog" aria-modal="true" aria-labelledby="recharge-title" :aria-busy="loading || busy">
        <header class="dialog-header">
          <div>
            <h3 id="recharge-title" class="dialog-title">充值积分</h3>
            <div v-if="!order && authUser?.api_call_count != null" class="recharge-balance">
              <Icon icon="lucide:coins" width="15" aria-hidden="true" />
              当前余额 {{ formatConsumedPoints(authUser.api_call_count) }} 积分
            </div>
          </div>
          <button type="button" class="dialog-close" aria-label="关闭" @click="emit('close')">
            <Icon icon="lucide:x" width="18" aria-hidden="true" />
          </button>
        </header>
        <div class="dialog-body">
          <p v-if="loading" class="recharge-empty" role="status">加载中…</p>
          <template v-else-if="order">
            <div class="recharge-result" role="status" aria-live="polite">
              <Icon :icon="statusIcon" width="32" :class="{ paid: order.status === 'paid' }" aria-hidden="true" />
              <strong>{{ statusLabel }}</strong>
              <span>{{ points(order.api_count) }} 积分 · ¥{{ money(order.amount) }}</span>
              <p v-if="order.status === 'pending'">请在收银台完成支付，到账后积分会自动更新。</p>
              <code>订单号 {{ order.out_trade_no }}</code>
            </div>
            <div class="recharge-order-actions">
              <button v-if="order.status === 'pending' || order.status === 'expired'" class="recharge-link" type="button" :disabled="checking" @click="checkPayment">{{ checking ? '检查中…' : '检查付款结果' }}</button>
              <button v-if="order.status === 'expired' || order.status === 'failed'" class="recharge-link" type="button" @click="order = null">重新选择</button>
            </div>
          </template>
          <template v-else-if="catalog">
            <div class="recharge-products" role="group" aria-label="充值套餐">
              <button v-for="product in products" :key="product.id" type="button" class="recharge-product"
                :aria-pressed="productId === product.id" :disabled="busy" @click="productId = product.id">
                <span class="recharge-points"><strong>{{ points(product.api_count) }}</strong> 积分</span>
                <span class="recharge-price">¥{{ money(product.price) }}</span>
                <Icon v-if="productId === product.id" class="recharge-check" icon="lucide:check" width="12" aria-hidden="true" />
              </button>
            </div>
            <template v-if="catalog.payment_methods.length && products.length">
              <h4 id="recharge-method-title">支付方式</h4>
              <div class="recharge-methods" role="group" aria-labelledby="recharge-method-title">
                <button v-for="method in catalog.payment_methods" :key="method.type" type="button" class="recharge-method"
                  :aria-pressed="payType === method.type" :disabled="busy" @click="payType = method.type">
                  <svg v-if="method.type === 'wxpay'" width="21" height="21" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#07b96a" d="M12 2C5.9 2 1 6.1 1 11.2c0 2.9 1.6 5.4 4.1 7.1l-.8 3.3a.4.4 0 0 0 .6.4l3.7-2.1c1.1.3 2.2.5 3.4.5 6.1 0 11-4.1 11-9.2S18.1 2 12 2Z" />
                    <path fill="white" d="m6.1 8.8 4 2.1L21 5.6l.6.8-10.2 8.5a1 1 0 0 1-1.6-.2Z" />
                  </svg>
                  <svg v-else-if="method.type === 'alipay'" width="21" height="21" viewBox="0 0 24 24" aria-hidden="true">
                    <rect width="24" height="24" rx="5" fill="#1677ff" />
                    <path fill="white" fill-rule="evenodd" d="M10.4 3.5h3v2.6h6.3v1.2h-6.3v2.2h4.9c-.5 2.2-1.4 4.1-2.6 5.7 3.3 1.1 5.9 1.8 8.3 2.2v3.5c-3.4-1-6.4-2.4-9.9-4-2.1 2.2-4.9 3.6-8 3.6-5.7 0-5.8-7.2.6-7.2 2 0 4.1.5 6.5 1.2.7-1.1 1.3-2.4 1.6-3.8H5V9.5h5.4V7.3H4V6.1h6.4Zm1.6 12.4c-2.1-.9-4-1.6-5.7-1.6-4.1 0-4 4.6-.4 4.6 2.4 0 4.4-1.1 6.1-3Z" />
                  </svg>
                  {{ method.label }}
                  <Icon v-if="payType === method.type" class="recharge-check" icon="lucide:check" width="12" aria-hidden="true" />
                </button>
              </div>
            </template>
            <p v-else class="recharge-empty">软件充值暂未开放，请稍后再试。</p>
          </template>
          <p v-if="error" class="recharge-error" role="alert">{{ error }}</p>
          <button v-if="!loading && !catalog" class="recharge-link" type="button" @click="load">重新加载</button>
        </div>
        <footer v-if="order || catalog" class="account-dialog-footer recharge-footer">
          <div v-if="!order && selectedProduct && payType" class="recharge-total" aria-live="polite">
            应付 <strong>¥{{ money(selectedProduct.price) }}</strong>
          </div>
          <button v-if="!order || order.status === 'pending'" class="btn-confirm" type="button"
            :disabled="loading || busy || (!order && (!selectedProduct?.id || !payType))" @click="pay">
            {{ busy ? '打开中…' : order ? '继续支付' : '去支付' }}
            <Icon v-if="!busy" icon="lucide:chevron-right" width="16" aria-hidden="true" />
          </button>
          <button v-else class="account-dialog-cancel" type="button" @click="emit('close')">{{ order.status === 'paid' ? '完成' : '关闭' }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import '../../utils/ui/agentIcons'
import { formatConsumedPoints } from '../../services/app/accountHistory'
import { authRevision, authUser, fetchAuthUser, isLoggedIn } from '../../services/app/auth'
import { createRechargeOrder, getRechargeCatalog, getRechargeOrder, getRechargeOrders, openRechargeCheckout,
  type RechargeCatalog, type RechargeMethod, type RechargeOrder } from '../../services/app/recharge'

const emit = defineEmits<{ close: [] }>()
const catalog = ref<RechargeCatalog | null>(null)
const order = ref<RechargeOrder | null>(null)
const productId = ref('')
const payType = ref<RechargeMethod | ''>('')
const loading = ref(true), busy = ref(false), checking = ref(false), error = ref('')
const controller = new AbortController()
const owner = authUser.value?.id, revision = authRevision.value
let timer: ReturnType<typeof setTimeout> | undefined
const current = () => !controller.signal.aborted && isLoggedIn.value && authUser.value?.id === owner && authRevision.value === revision
const points = (value: number) => new Intl.NumberFormat('zh-CN').format(value)
const money = (value: number) => Number(value).toFixed(2)
const products = computed(() => [...(catalog.value?.products ?? [])].sort((a, b) => a.api_count - b.api_count))
const selectedProduct = computed(() => products.value.find(product => product.id === productId.value))
const statusIcon = computed(() => {
  if (order.value?.status === 'paid') return 'lucide:circle-check'
  return order.value?.status === 'pending' ? 'lucide:clock' : 'lucide:circle-minus'
})
const statusLabel = computed(() => ({ pending: '等待支付', paid: '充值成功', refunded: '已退款', failed: '支付未完成', expired: '订单已过期' })[order.value?.status || 'pending'])

function scheduleCheck() {
  clearTimeout(timer)
  if (current() && order.value?.status === 'pending') timer = setTimeout(() => void checkPayment(), 5000)
}
async function checkPayment() {
  if (!current() || !order.value || checking.value) return
  checking.value = true
  clearTimeout(timer)
  try {
    const value = await getRechargeOrder(order.value.out_trade_no, controller.signal)
    if (!current()) return
    order.value = value
    error.value = ''
    if (value.status === 'paid') {
      await fetchAuthUser()
      if (current()) window.dispatchEvent(new Event('recharge-confirmed'))
    }
  } catch (reason) {
    if (current()) error.value = reason instanceof Error ? reason.message : '暂时无法查询付款结果，请重试'
  } finally {
    checking.value = false
    scheduleCheck()
  }
}
async function load() {
  if (!current()) return
  loading.value = true
  error.value = ''
  try {
    const [products, history] = await Promise.all([getRechargeCatalog(controller.signal), getRechargeOrders(controller.signal)])
    if (!current()) return
    catalog.value = products
    productId.value = products.products[0]?.id || ''
    payType.value = products.payment_methods[0]?.type || ''
    // 关闭窗口或重启后仍可恢复未完成订单，避免为同一次充值反复下单。
    order.value = history.orders.find(item => item.status === 'pending') || null
    if (order.value) void checkPayment()
  } catch (reason) {
    if (current()) error.value = reason instanceof Error ? reason.message : '加载充值信息失败'
  } finally { loading.value = false }
}
async function pay() {
  if (!current() || busy.value || loading.value) return
  busy.value = true
  error.value = ''
  try {
    if (!order.value) {
      if (!productId.value || !payType.value) return
      const value = await createRechargeOrder(productId.value, payType.value, controller.signal)
      if (!current()) return
      order.value = value
    }
    if (order.value.status !== 'pending') return
    await openRechargeCheckout(order.value.pay_link)
  } catch (reason) {
    if (current()) error.value = reason instanceof Error ? reason.message : '打开支付页面失败，请重试'
  } finally { busy.value = false; scheduleCheck() }
}
function stop() { controller.abort(); clearTimeout(timer) }
function escape(event: KeyboardEvent) { if (event.key === 'Escape') emit('close') }
function focused() { if (order.value?.status === 'pending') void checkPayment() }
watch([authRevision, () => authUser.value?.id, isLoggedIn], () => {
  if (!current()) { stop(); emit('close') }
})
onMounted(() => { void load(); document.addEventListener('keydown', escape); window.addEventListener('focus', focused) })
onUnmounted(() => { stop(); document.removeEventListener('keydown', escape); window.removeEventListener('focus', focused) })
</script>

<style scoped>
.recharge-panel {
  --muted: color-mix(in srgb, var(--text-primary) 24%, var(--text-secondary));
  --gutter: clamp(16px, 5vw, 24px);
  width: min(452px, calc(100vw - 32px));
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  box-shadow: 0 12px 48px rgba(0, 0, 0, .16), 0 2px 8px rgba(0, 0, 0, .06);
}
.recharge-panel > .dialog-header { align-items: flex-start; padding: 18px 18px 0 var(--gutter); }
.recharge-panel .dialog-header::after { display: none; }
.recharge-panel .dialog-title { font-size: 19px; line-height: 32px; color: inherit; }
.recharge-balance { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; line-height: 20px; margin-top: 2px; }
.recharge-balance svg { color: var(--recharge-button-hover-bg); }
.recharge-panel > .dialog-body { padding: 20px var(--gutter) 0; max-height: none; }
.recharge-panel > .dialog-body:last-child { padding-bottom: var(--gutter); }
.recharge-panel button:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
.recharge-panel button:disabled { opacity: .5; cursor: default; }
.recharge-products, .recharge-methods {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.recharge-product, .recharge-method {
  position: relative;
  border: 0;
  border-radius: 13px;
  background: transparent;
  color: var(--text-primary);
  box-shadow: inset 0 0 0 1px var(--border-color);
  text-align: left;
  cursor: pointer;
}
.recharge-panel [aria-pressed="false"]:enabled:hover { background: var(--hover-bg); }
.recharge-panel [aria-pressed="true"] {
  background: color-mix(in srgb, var(--text-primary) 5%, transparent);
  box-shadow: inset 0 0 0 1.5px var(--text-primary);
}
.recharge-product { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; padding: 14px 34px 14px 16px; }
.recharge-points { font-size: 12px; font-weight: 500; line-height: 25px; overflow-wrap: anywhere; }
.recharge-points strong { font-size: 20px; font-weight: 600; }
.recharge-price { color: var(--muted); font-size: 14px; line-height: 20px; }
.recharge-check {
  position: absolute;
  right: 13px;
  top: 14px;
  padding: 3px;
  box-sizing: content-box;
  border-radius: 50%;
  color: var(--platform-config-dialog-bg);
  background: var(--text-primary);
  stroke-width: 3;
}
#recharge-method-title { font-size: 14px; font-weight: 600; margin: 22px 0 10px; line-height: 20px; }
.recharge-method { display: flex; align-items: center; gap: 9px; padding: 13px 36px 13px 15px; font-size: 14px; }
.recharge-method > svg { flex-shrink: 0; }
.recharge-method .recharge-check { top: 50%; transform: translateY(-50%); }
.recharge-method:only-child, .recharge-product:only-child { grid-column: 1 / -1; }
.recharge-footer {
  margin: 22px var(--gutter) 0;
  padding: 18px 0 22px;
  border-top: 1px solid var(--border-color);
}
.recharge-total { display: flex; align-items: baseline; gap: 9px; font-size: 13px; color: var(--muted); margin-right: auto; }
.recharge-total strong { color: var(--text-primary); font-size: 23px; font-weight: 600; }
.recharge-footer .btn-confirm {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  min-width: 116px;
  height: 40px;
  gap: 6px;
  color: var(--platform-config-dialog-bg);
  background: var(--text-primary);
  border-radius: 12px;
}
.recharge-empty, .recharge-result p { font-size: 13px; line-height: 1.6; color: var(--muted); margin: 0; }
.recharge-products:not(:empty) + .recharge-empty { margin-top: 18px; }
.recharge-result { display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; font-size: 14px; }
.recharge-result strong { font-size: 18px; }
.recharge-result .paid { color: var(--color-success); }
.recharge-result code { font-size: 11px; color: var(--muted); overflow-wrap: anywhere; user-select: text; }
.recharge-order-actions { display: flex; justify-content: center; gap: 16px; }
.recharge-error { font-size: 13px; color: var(--multi-model-tab-failed-text, #b94343); line-height: 1.6; margin: 12px 0 0; }
.recharge-link { margin-top: 8px; padding: 4px 0; border: 0; background: transparent; color: var(--text-primary); font-size: 13px; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
@media (prefers-reduced-motion: no-preference) {
  .recharge-product, .recharge-method { transition: background-color 140ms ease, box-shadow 140ms ease; }
}
@media (max-width: 420px) {
  .recharge-product { padding: 12px; }
  .recharge-points strong { font-size: 17px; }
  .recharge-product .recharge-check { top: auto; bottom: 12px; right: 10px; }
  .recharge-method { padding: 12px 30px 12px 10px; gap: 6px; font-size: 13px; }
  .recharge-method .recharge-check { right: 9px; }
  .recharge-footer .btn-confirm { min-width: 96px; }
}
@media (max-width: 355px) {
  .recharge-methods { grid-template-columns: 1fr; }
}
@media (max-height: 510px) {
  .recharge-panel > .dialog-body { padding-top: 12px; }
  .recharge-product, .recharge-method { padding-block: 9px; }
  #recharge-method-title { margin-top: 14px; }
  .recharge-footer { margin-top: 12px; padding-block: 12px; }
}
</style>
