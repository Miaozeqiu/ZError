<template>
  <Teleport to="body">
    <div class="dialog-overlay dialog-overlay--vue" @click.self="emit('close')">
      <section class="dialog-panel recharge-panel" role="dialog" aria-modal="true" aria-labelledby="recharge-title" :aria-busy="loading || busy">
        <header class="dialog-header"><h3 id="recharge-title" class="dialog-title">充值积分</h3></header>
        <div class="dialog-body">
          <p v-if="loading" role="status">加载中…</p>
          <template v-else-if="order">
            <div class="recharge-result" role="status" aria-live="polite">
              <strong>{{ statusLabel }}</strong>
              <span>{{ points(order.api_count) }} 积分 · ¥{{ money(order.amount) }}</span>
              <p v-if="order.status === 'pending'">请在打开的收银台完成支付，到账后会自动更新积分。</p>
              <code>{{ order.out_trade_no }}</code>
            </div>
            <button v-if="order.status === 'pending' || order.status === 'expired'" class="recharge-link" type="button" :disabled="checking" @click="checkPayment">{{ checking ? '检查中…' : '检查付款结果' }}</button>
            <button v-if="order.status === 'expired' || order.status === 'failed'" class="recharge-link" type="button" @click="order = null">重新选择</button>
          </template>
          <template v-else-if="catalog">
            <div class="recharge-products" role="group" aria-label="充值套餐">
              <button v-for="product in catalog.products" :key="product.id" type="button" class="recharge-product" :class="{ selected: productId === product.id }" :aria-pressed="productId === product.id" :disabled="busy" @click="productId = product.id">
                <strong>{{ points(product.api_count) }} 积分</strong><span>¥{{ money(product.price) }}</span>
              </button>
            </div>
            <div class="recharge-methods" role="group" aria-label="支付方式">
              <button v-for="method in catalog.payment_methods" :key="method.type" type="button" class="recharge-method" :class="{ selected: payType === method.type }" :aria-pressed="payType === method.type" :disabled="busy" @click="payType = method.type">{{ method.label }}</button>
            </div>
            <p v-if="!catalog.payment_methods.length" class="recharge-empty">软件充值暂未开放，请稍后再试。</p>
          </template>
          <p v-if="error" class="recharge-error" role="alert">{{ error }}</p>
          <button v-if="!loading && !catalog" class="recharge-link" type="button" @click="load">重新加载</button>
        </div>
        <footer class="account-dialog-footer recharge-footer">
          <button type="button" class="account-dialog-cancel" @click="emit('close')">{{ order?.status === 'paid' ? '完成' : '关闭' }}</button>
          <button v-if="!order || order.status === 'pending'" class="btn-confirm" type="button" :disabled="loading || busy || (!order && (!productId || !payType))" @click="pay">{{ busy ? '打开中…' : order ? '继续支付' : '去支付' }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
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
.recharge-panel { width: min(460px, calc(100vw - 32px)); }
.recharge-panel .dialog-header { justify-content: center; }
.recharge-products { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.recharge-product, .recharge-method { border: 0; border-radius: 12px; background: var(--bg-primary); color: var(--text-primary); cursor: pointer; }
.recharge-product { display: flex; flex-direction: column; gap: 9px; align-items: flex-start; padding: 18px; }
.recharge-product strong { font-size: 15px; font-weight: 600; }
.recharge-product span { font-size: 14px; color: var(--text-secondary); }
.recharge-product.selected, .recharge-method.selected { background: color-mix(in srgb, var(--accent-color, #f5a623) 14%, var(--bg-primary)); box-shadow: inset 0 0 0 1.5px var(--accent-color, #f5a623); }
.recharge-methods { display: flex; gap: 10px; margin-top: 20px; }
.recharge-method { flex: 1; padding: 12px; font-size: 14px; }
button:disabled { opacity: .5; cursor: default; }
.recharge-footer { padding: 0 24px 24px; }
.recharge-empty, .recharge-result p { font-size: 13px; line-height: 1.6; color: var(--text-secondary); }
.recharge-result { display: flex; flex-direction: column; gap: 12px; }
.recharge-result strong { font-size: 18px; }
.recharge-result code { font-size: 11px; color: var(--text-secondary); overflow-wrap: anywhere; user-select: text; }
.recharge-error { font-size: 13px; color: var(--multi-model-tab-failed-text, #b94343); line-height: 1.6; }
.recharge-link { padding: 8px 0; margin-right: 16px; border: 0; background: transparent; color: var(--text-primary); font-size: 13px; text-decoration: underline; cursor: pointer; }
@media (max-width: 380px) { .recharge-products { grid-template-columns: 1fr; } }
</style>
