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
        <template v-if="tab === 'usage'">
          <form class="usage-filters" aria-label="积分消耗日期筛选" @submit.prevent="applyUsageRange">
            <div class="usage-presets">
              <button v-for="days in usagePresets" :key="days" type="button" class="profile-button"
                :aria-pressed="activePreset === days" @click="setUsagePreset(days)">最近 {{ days }} 天</button>
            </div>
            <div class="usage-dates">
              <label>开始日期<input v-model="draftStart" type="date" required :max="todayKey"></label>
              <label>结束日期<input v-model="draftEnd" type="date" required :min="draftStart || undefined" :max="todayKey"></label>
              <button class="profile-button" type="submit">应用</button>
            </div>
          </form>
          <p v-if="rangeError" class="profile-error" role="alert">{{ rangeError }}</p>
          <p v-if="sharedBalance" class="profile-description">当前使用共享积分。</p>
        </template>
        <p v-if="error" class="profile-error" role="alert">{{ error }}<button type="button" class="profile-text-button" @click="load(tab === 'usage')">重试</button></p>
        <template v-if="tab === 'usage'">
          <ProfileUsageCharts v-if="!busy && !error" :records="usage" :range="usageRange" />
          <section class="usage-details" aria-labelledby="usage-details-title">
            <header class="usage-details-header">
              <h2 id="usage-details-title">具体消耗</h2>
              <span v-if="!busy && !error">共 {{ usage.length }} 条</span>
            </header>
            <div class="profile-table-wrap usage-table-wrap" :aria-busy="busy">
              <table v-if="usage.length" class="usage-table">
                <thead><tr><th>时间</th><th>模型</th><th class="profile-number">输入 Token</th><th class="profile-number">输出 Token</th><th class="profile-number">消耗积分</th><th>状态</th></tr></thead>
                <tbody><tr v-for="item in visibleUsage" :key="item.id">
                  <td>{{ formatDate(item.created_at) }}</td>
                  <td class="profile-model" :title="item.model">{{ item.model || '未知模型' }}</td>
                  <td class="profile-number">{{ formatPoints(item.input_tokens) }}</td>
                  <td class="profile-number">{{ formatPoints(item.output_tokens) }}</td>
                  <td class="profile-number">{{ consumedPoints(item) }}</td>
                  <td>{{ usageStatus(item.status) }}</td>
                </tr></tbody>
              </table>
              <p v-else-if="busy" class="profile-empty" role="status">正在加载积分消耗…</p>
              <p v-else-if="!error" class="profile-empty">所选日期内暂无积分消耗记录</p>
            </div>
            <nav v-if="usage.length" class="usage-pagination" aria-label="积分消耗明细分页">
              <button class="profile-button" type="button" :disabled="usagePage <= 1" @click="usagePage--">上一页</button>
              <span>第 {{ usagePage }} / {{ totalUsagePages }} 页</span>
              <button class="profile-button" type="button" :disabled="usagePage >= totalUsagePages" @click="usagePage++">下一页</button>
            </nav>
          </section>
        </template>
        <div v-if="tab === 'orders' && orders.length" class="profile-table-wrap">
          <table><thead><tr><th>时间</th><th>订单</th><th>积分</th><th>金额</th><th>状态</th><th></th></tr></thead>
            <tbody><tr v-for="item in orders" :key="item.out_trade_no">
              <td>{{ formatDate(item.created_at) }}</td><td><strong>{{ item.product_name }}</strong><small class="profile-order-number">{{ item.out_trade_no }}</small></td>
              <td class="profile-number">{{ formatPoints(item.api_count) }}</td><td>¥{{ Number(item.amount).toFixed(2) }}</td><td>{{ orderStatus(item.status) }}</td>
              <td><button v-if="item.status === 'pending'" type="button" class="profile-text-button" :disabled="paying === item.out_trade_no" @click="continuePayment(item)">{{ paying === item.out_trade_no ? '打开中…' : '继续支付' }}</button></td>
            </tr></tbody>
          </table>
        </div>
        <template v-if="tab === 'orders'">
          <p v-if="busy" class="profile-empty" role="status">加载中…</p>
          <p v-else-if="!error && !orders.length" class="profile-empty">还没有充值订单</p>
          <button v-if="nextCursor && !busy" type="button" class="profile-button profile-more" @click="load(false)">加载更多</button>
        </template>
      </template>
      <section v-else class="profile-empty"><p>登录后查看积分和订单。</p><button class="profile-button primary" type="button" @click="openLoginDialog">登录</button></section>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { authRevision, authUser, fetchAuthUser, isLoggedIn, openLoginDialog, userDisplayName } from '../services/app/auth'
import { consumedPoints, getPointsHistory, type PointsUsage } from '../services/app/accountHistory'
import { getRechargeOrders, openRechargeCheckout, openRechargeDialog, type RechargeOrder } from '../services/app/recharge'
import ProfileUsageCharts from './profile/ProfileUsageCharts.vue'
import { offsetDays, recentUsageDates, usageDate, usageDateKey, type UsageDateRange } from './profile/usageDates'

const tab = ref<'usage' | 'orders'>('usage')
const usage = ref<PointsUsage[]>([]), orders = ref<RechargeOrder[]>([])
const busy = ref(false), error = ref(''), nextCursor = ref(''), sharedBalance = ref(false), paying = ref('')
const usagePresets = [7, 30] as const
const usagePageSize = 8
const usagePage = ref(1)
const totalUsagePages = computed(() => Math.max(1, Math.ceil(usage.value.length / usagePageSize)))
const visibleUsage = computed(() => usage.value.slice((usagePage.value - 1) * usagePageSize, usagePage.value * usagePageSize))
const activePreset = ref<7 | 30 | null>(30)
const todayKey = ref(usageDateKey(new Date()))
const usageRange = ref<UsageDateRange>(recentUsageDates(30))
const draftStart = ref(usageRange.value.start), draftEnd = ref(usageRange.value.end)
const rangeError = ref('')
let controller: AbortController | undefined, generation = 0, disposed = false
const formatPoints = (value?: number) => value == null || !Number.isFinite(Number(value)) ? '—' : new Intl.NumberFormat('zh-CN').format(value)
const formatDate = (value?: string | null) => {
  const date = new Date(value || '')
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '—'
}
const usageStatus = (status: PointsUsage['status']) => ({ completed: '已完成', refunded: '已退回', reserved: '处理中', uncertain: '待核对' })[status] || '待核对'
const orderStatus = (status: RechargeOrder['status']) => ({ pending: '待支付', paid: '已支付', refunded: '已退款', expired: '已过期', failed: '未完成' })[status] || '待核对'

function applyUsageRange() {
  todayKey.value = usageDateKey(new Date())
  const start = usageDate(draftStart.value)
  const end = usageDate(draftEnd.value)
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end || draftEnd.value > todayKey.value) {
    rangeError.value = '请选择有效的起止日期，结束日期须在开始日期与今天之间。'
    return
  }
  rangeError.value = ''
  activePreset.value = null
  usageRange.value = { start: draftStart.value, end: draftEnd.value }
  void load()
}

function setUsagePreset(days: 7 | 30) {
  activePreset.value = days
  const range = recentUsageDates(days)
  todayKey.value = range.end
  rangeError.value = ''
  draftStart.value = range.start
  draftEnd.value = range.end
  usageRange.value = range
  void load()
}

async function load(reset = true) {
  if (disposed || !isLoggedIn.value || !authUser.value?.id || (!reset && busy.value)) return
  controller?.abort()
  controller = new AbortController()
  const signal = controller.signal, run = ++generation, owner = authUser.value.id, revision = authRevision.value, kind = tab.value
  const current = () => !disposed && !signal.aborted && run === generation && authUser.value?.id === owner && authRevision.value === revision
  if (reset) { usage.value = []; usagePage.value = 1; orders.value = []; nextCursor.value = '' }
  busy.value = true
  error.value = ''
  try {
    if (kind === 'usage') {
      const start = usageDate(usageRange.value.start).getTime()
      const end = offsetDays(usageDate(usageRange.value.end), 1).getTime()
      const records = new Map<string, { item: PointsUsage; time: number }>()
      const seenCursors = new Set<string>()
      let cursor = ''
      do {
        const page = await getPointsHistory(signal, cursor)
        if (!current()) return
        sharedBalance.value = page.shared_dorm_balance
        for (const item of page.requests) {
          const time = Date.parse(item.created_at)
          if (time >= start && time < end && !records.has(item.id)) records.set(item.id, { item, time })
        }
        // 流水按时间由近到远返回，跨过开始日期后即可结束。
        const lastTime = Date.parse(page.requests.at(-1)?.created_at || '')
        if (lastTime < start) break
        cursor = page.next_cursor || ''
        if (cursor && seenCursors.has(cursor)) throw new Error('积分流水分页未能继续，请重试')
        seenCursors.add(cursor)
      } while (cursor)
      usage.value = [...records.values()].sort((a, b) => b.time - a.time).map(row => row.item)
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
  controller?.abort(); generation++; busy.value = false; error.value = ''; nextCursor.value = ''; usage.value = []; usagePage.value = 1; orders.value = []; sharedBalance.value = false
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
.profile-number { font-variant-numeric: tabular-nums; white-space: nowrap; }
.profile-empty { text-align: center; color: var(--text-secondary); font-size: 14px; padding: 32px; }
.profile-error { color: var(--multi-model-tab-failed-text, #b94343); font-size: 13px; }
.profile-text-button { border: 0; background: transparent; color: inherit; cursor: pointer; font-size: 12px; text-decoration: underline; white-space: nowrap; }
.profile-more { display: block; margin: 20px auto; }
.usage-filters, .usage-presets, .usage-dates { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; }
.usage-filters { justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.usage-presets .profile-button, .usage-dates .profile-button, .usage-pagination .profile-button { min-height: 32px; padding: 6px 12px; }
.usage-presets .profile-button[aria-pressed="true"] { color: var(--text-primary); background: color-mix(in srgb, #168678 17%, var(--bg-secondary)); font-weight: 600; }
.usage-dates label { display: grid; gap: 4px; color: var(--text-tertiary); font-size: 12px; }
.usage-dates input { box-sizing: border-box; min-height: 32px; padding: 4px 8px; border: 1px solid var(--border-primary); border-radius: 8px; background: var(--bg-secondary); color: var(--text-primary); font: inherit; font-variant-numeric: tabular-nums; }
[data-theme="dark"] .usage-dates input { color-scheme: dark; }
.usage-details { margin-top: 18px; border: 1px solid var(--border-primary); border-radius: 12px; }
.usage-details-header, .usage-pagination { display: flex; align-items: center; font-size: 12px; color: var(--text-tertiary); }
.usage-details-header { justify-content: space-between; min-height: 42px; padding: 0 14px; }
.usage-details-header h2 { margin: 0; font-size: 14px; color: var(--text-primary); }
.usage-table-wrap { height: 304px; overflow: auto; border-top: 1px solid var(--border-primary); }
.usage-table { min-width: 650px; table-layout: fixed; border-collapse: separate; border-spacing: 0; }
.usage-table th, .usage-table td { box-sizing: border-box; height: 33px; padding: 0 12px; white-space: nowrap; }
.usage-table thead th { position: sticky; top: 0; z-index: 1; background: var(--bg-secondary); }
.usage-table th:first-child { width: 152px; }
.usage-table th:nth-child(3), .usage-table th:nth-child(4) { width: 89px; }
.usage-table th:nth-child(5) { width: 95px; }
.usage-table th:last-child { width: 77px; }
.usage-table .profile-number { overflow: hidden; text-align: right; text-overflow: ellipsis; }
.usage-table .profile-model { overflow: hidden; text-overflow: ellipsis; }
.usage-table-wrap .profile-empty { display: grid; box-sizing: border-box; height: 100%; margin: 0; place-items: center; }
.usage-pagination { justify-content: flex-end; gap: 10px; padding: 8px 12px; border-top: 1px solid var(--border-primary); font-variant-numeric: tabular-nums; }
button:disabled { opacity: .5; cursor: default; }
@media (max-width: 700px) { .profile-content { padding: 20px; } .profile-account { gap: 16px; padding: 18px; } }
</style>
