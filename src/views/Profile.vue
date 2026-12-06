<template>
  <main class="profile-page">
    <div class="profile-content">
      <header class="profile-header"><h1>个人中心</h1><button class="profile-button" type="button" :disabled="busy" @click="reload">刷新</button></header>
      <template v-if="isLoggedIn">
        <section class="profile-account">
          <div><h2>{{ userDisplayName() }}</h2><p>#{{ authUser?.id || '—' }}</p></div>
          <div class="profile-points"><span>积分</span><strong>{{ formatPoints(authUser?.api_call_count) }}</strong></div>
          <button class="profile-button primary" type="button" @click="openRechargeDialog">充值</button>
        </section>
        <nav class="profile-tabs" aria-label="账户记录">
          <button type="button" :class="{ selected: tab === 'usage' }" :aria-pressed="tab === 'usage'" @click="tab = 'usage'">积分消耗</button>
          <button type="button" :class="{ selected: tab === 'orders' }" :aria-pressed="tab === 'orders'" @click="tab = 'orders'">充值订单</button>
        </nav>
        <p v-if="tab === 'usage'" class="profile-description">软件 AI 服务的实际积分消耗。{{ sharedBalance ? '当前使用共享积分。' : '' }}</p>
        <p v-if="error" class="profile-error" role="alert">{{ error }}<button type="button" class="profile-text-button" @click="load(false)">重试</button></p>
        <div v-if="tab === 'usage' && usage.length" class="profile-table-wrap">
          <table><thead><tr><th>时间</th><th>模型</th><th>消耗积分</th><th>状态</th></tr></thead>
            <tbody><tr v-for="item in usage" :key="item.id">
              <td>{{ formatDate(item.created_at) }}</td>
              <td><strong class="profile-model">{{ item.model }}</strong><small>输入 {{ formatPoints(item.input_tokens) }} · 输出 {{ formatPoints(item.output_tokens) }}</small></td>
              <td class="profile-number">{{ consumedPoints(item) }}</td><td>{{ usageStatus(item.status) }}</td>
            </tr></tbody>
          </table>
        </div>
        <div v-if="tab === 'orders' && orders.length" class="profile-table-wrap">
          <table><thead><tr><th>时间</th><th>订单</th><th>积分</th><th>金额</th><th>状态</th><th></th></tr></thead>
            <tbody><tr v-for="item in orders" :key="item.out_trade_no">
              <td>{{ formatDate(item.created_at) }}</td><td><strong>{{ item.product_name }}</strong><small class="profile-order-number">{{ item.out_trade_no }}</small></td>
              <td class="profile-number">{{ formatPoints(item.api_count) }}</td><td>¥{{ Number(item.amount).toFixed(2) }}</td><td>{{ orderStatus(item.status) }}</td>
              <td><button v-if="item.status === 'pending'" type="button" class="profile-text-button" :disabled="paying === item.out_trade_no" @click="continuePayment(item)">{{ paying === item.out_trade_no ? '打开中…' : '继续支付' }}</button></td>
            </tr></tbody>
          </table>
        </div>
        <p v-if="busy" class="profile-empty" role="status">加载中…</p>
        <p v-else-if="!error && !(tab === 'usage' ? usage.length : orders.length)" class="profile-empty">{{ tab === 'usage' ? '还没有积分消耗记录' : '还没有充值订单' }}</p>
        <button v-if="nextCursor && !busy" type="button" class="profile-button profile-more" @click="load(false)">加载更多</button>
      </template>
      <section v-else class="profile-empty"><p>登录后查看积分和订单。</p><button class="profile-button primary" type="button" @click="openLoginDialog">登录</button></section>
    </div>
  </main>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { authRevision, authUser, fetchAuthUser, isLoggedIn, openLoginDialog, userDisplayName } from '../services/app/auth'
import { consumedPoints, getPointsHistory, type PointsUsage } from '../services/app/accountHistory'
import { getRechargeOrders, openRechargeCheckout, openRechargeDialog, type RechargeOrder } from '../services/app/recharge'

const tab = ref<'usage' | 'orders'>('usage')
const usage = ref<PointsUsage[]>([]), orders = ref<RechargeOrder[]>([])
const busy = ref(false), error = ref(''), nextCursor = ref(''), sharedBalance = ref(false), paying = ref('')
let controller: AbortController | undefined, generation = 0, disposed = false
const formatPoints = (value?: number) => value == null || !Number.isFinite(Number(value)) ? '—' : new Intl.NumberFormat('zh-CN').format(value)
const formatDate = (value?: string | null) => {
  const date = new Date(value || '')
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '—'
}
const usageStatus = (status: PointsUsage['status']) => ({ completed: '已完成', refunded: '已退回', reserved: '处理中', uncertain: '待核对' })[status] || '待核对'
const orderStatus = (status: RechargeOrder['status']) => ({ pending: '待支付', paid: '已支付', refunded: '已退款', expired: '已过期', failed: '未完成' })[status] || '待核对'

async function load(reset = true) {
  if (disposed || !isLoggedIn.value || !authUser.value?.id || (!reset && busy.value)) return
  controller?.abort()
  controller = new AbortController()
  const signal = controller.signal, run = ++generation, owner = authUser.value.id, revision = authRevision.value, kind = tab.value
  const current = () => !disposed && !signal.aborted && run === generation && authUser.value?.id === owner && authRevision.value === revision
  if (reset) { usage.value = []; orders.value = []; nextCursor.value = '' }
  busy.value = true
  error.value = ''
  try {
    if (kind === 'usage') {
      const page = await getPointsHistory(signal, nextCursor.value)
      if (!current()) return
      usage.value.push(...page.requests.filter(item => !usage.value.some(old => old.id === item.id)))
      sharedBalance.value = page.shared_dorm_balance
      nextCursor.value = page.next_cursor || ''
    } else {
      const page = await getRechargeOrders(signal, nextCursor.value, 20)
      if (!current()) return
      orders.value.push(...page.orders.filter(item => !orders.value.some(old => old.out_trade_no === item.out_trade_no)))
      nextCursor.value = page.next_cursor || ''
    }
  } catch (reason) {
    if (current()) error.value = reason instanceof Error ? reason.message : '暂时无法获取记录，请重试'
  } finally { if (current()) busy.value = false }
}
function reset() {
  controller?.abort(); generation++; busy.value = false; error.value = ''; nextCursor.value = ''; usage.value = []; orders.value = []; sharedBalance.value = false
  if (isLoggedIn.value) void load()
}
function reload() { if (!isLoggedIn.value) return; void fetchAuthUser().catch(() => {}); void load() }
async function continuePayment(order: RechargeOrder) {
  if (paying.value || !isLoggedIn.value) return
  paying.value = order.out_trade_no
  try { await openRechargeCheckout(order.pay_link) }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '打开支付页面失败' }
  finally { paying.value = '' }
}
watch([tab, authRevision, () => authUser.value?.id, isLoggedIn], reset)
onMounted(() => { reload(); window.addEventListener('focus', reload); window.addEventListener('recharge-confirmed', reload) })
onUnmounted(() => { disposed = true; controller?.abort(); generation++; window.removeEventListener('focus', reload); window.removeEventListener('recharge-confirmed', reload) })
</script>

<style scoped>
.profile-page { height: 100%; overflow: auto; color: var(--text-primary); background: var(--bg-secondary); }
.profile-content { max-width: 1040px; margin: 0 auto; padding: 32px; }
.profile-header, .profile-account { display: flex; align-items: center; gap: 24px; }
.profile-header { justify-content: space-between; margin-bottom: 24px; }
h1 { margin: 0; font-size: 24px; font-weight: 650; }
.profile-account { padding: 24px; border-radius: 16px; background: var(--bg-primary); flex-wrap: wrap; }
h2 { margin: 0 0 6px; font-size: 18px; font-weight: 600; }
.profile-account p, .profile-points > span, .profile-description, small { color: var(--text-secondary); font-size: 12px; }
.profile-account p { margin: 0; }
.profile-points { display: flex; flex-direction: column; gap: 5px; margin-left: auto; }
.profile-points strong { font-size: 26px; font-weight: 600; font-variant-numeric: tabular-nums; }
.profile-button { border: 0; border-radius: 10px; padding: 10px 18px; background: var(--bg-primary); color: var(--text-primary); cursor: pointer; font: inherit; font-size: 13px; }
.profile-button.primary { background: #f4aa0a; color: #fff; }
.profile-tabs { display: flex; gap: 6px; margin: 28px 0 18px; }
.profile-tabs button { border: 0; border-radius: 10px; padding: 10px 16px; background: transparent; color: var(--text-secondary); font-size: 14px; cursor: pointer; }
.profile-tabs button.selected { background: var(--bg-primary); color: var(--text-primary); font-weight: 600; }
.profile-table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
th { font-size: 12px; font-weight: 500; color: var(--text-secondary); white-space: nowrap; }
th, td { padding: 14px 12px; border-bottom: 1px solid var(--border-primary); }
td:first-child { white-space: nowrap; font-size: 12px; }
td strong { font-weight: 500; }
td small { display: block; margin-top: 5px; }
.profile-order-number { font-size: 10px; overflow-wrap: anywhere; user-select: text; }
.profile-model { overflow-wrap: anywhere; }
.profile-number { font-variant-numeric: tabular-nums; white-space: nowrap; }
.profile-empty { text-align: center; color: var(--text-secondary); font-size: 14px; padding: 32px; }
.profile-error { color: var(--multi-model-tab-failed-text, #b94343); font-size: 13px; }
.profile-text-button { border: 0; background: transparent; color: inherit; cursor: pointer; font-size: 12px; text-decoration: underline; white-space: nowrap; }
.profile-more { display: block; margin: 20px auto; }
button:disabled { opacity: .5; cursor: default; }
@media (max-width: 700px) { .profile-content { padding: 20px; } .profile-account { gap: 16px; padding: 18px; } }
</style>
