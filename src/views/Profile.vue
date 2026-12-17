<template>
  <main class="profile-page workspace-panel">
    <div class="profile-content">
      <WorkspaceHeading title="个人中心" class="profile-header">
        <div v-if="isLoggedIn" class="profile-actions">
          <button class="profile-button profile-refresh" type="button" :disabled="busy" @click="refresh"><Icon icon="lucide:refresh-cw" width="15" height="15" aria-hidden="true" />刷新</button>
          <button class="profile-button" type="button" @click="logoutAuth">退出登录</button>
        </div>
      </WorkspaceHeading>

      <template v-if="isLoggedIn">
        <section class="profile-account" aria-label="账户">
          <div class="profile-identity">
            <Blobatar class="profile-avatar" :name="avatarSeed" :size="54" background="circle" :animate="false" aria-hidden="true" />
            <div class="profile-identity-text">
              <h2 :title="userDisplayName()">{{ userDisplayName() }}</h2>
              <p v-if="authUser" class="profile-account-meta">
                <span v-if="authUser.id > 0">#{{ authUser.id }}</span>
                <span v-if="authUser.campus_name">{{ authUser.campus_name }}</span>
                <span>{{ certificationStatus }}</span>
              </p>
            </div>
          </div>
          <div class="profile-balance">
            <div class="profile-points">
              <span>积分余额</span>
              <strong :title="balancePoints === '—' ? undefined : `${formatConsumedPoints(authUser?.api_call_count)} 积分`">{{ balancePoints }}</strong>
            </div>
            <button class="profile-button primary profile-recharge" type="button" @click="openRechargeDialog">充值</button>
          </div>
        </section>

        <div class="profile-toolbar">
          <SegmentedControl v-model="tab" class="profile-tabs" label="账户记录" :options="profileTabs">
            <template #icon="{ option }">
              <Icon :icon="profileTabIcons[option.value]" width="16" height="16" aria-hidden="true" />
            </template>
          </SegmentedControl>

          <div v-if="tab === 'usage'" class="usage-filters" role="group" aria-label="积分消耗日期筛选">
            <div class="usage-presets">
              <button v-for="days in usagePresets" :key="days" type="button" class="profile-button"
                :aria-pressed="activePreset === days" @click="setUsagePreset(days)">最近 {{ days }} 天</button>
            </div>
            <div class="usage-dates" :class="{ 'is-inactive': activePreset !== null }">
              <ProfileDatePicker label="开始日期" :model-value="usageRange.start" :max="usageRange.end" @update:model-value="setUsageDate('start', $event)" />
              <span class="usage-date-separator" aria-hidden="true">–</span>
              <ProfileDatePicker label="结束日期" :model-value="usageRange.end" :min="usageRange.start" :max="todayKey" @update:model-value="setUsageDate('end', $event)" />
            </div>
          </div>
        </div>

        <p v-if="tab === 'usage' && sharedBalance" class="profile-description">当前使用共享积分。</p>

        <p v-if="error" class="profile-error" role="alert">
          {{ error }}<button type="button" class="profile-text-button" @click="load(retryFromStart)">重试</button>
        </p>
        <p v-if="busy" class="sr-only" role="status">{{ tab === 'usage' ? '正在加载积分消耗' : '正在加载订单' }}</p>

        <template v-if="tab === 'usage'">
          <ProfileUsageCharts :summary="usageSummary" :loading="busy && !usageSummary" :show-model="Boolean(usageSummary) || !error"
            :daily="dailyUsage" @retry-daily="loadDailyUsage" />
          <section class="usage-details" aria-labelledby="usage-details-title">
            <header class="profile-panel-header">
              <h2 id="usage-details-title">具体消耗</h2>
              <span v-if="usageSummary">共 {{ usageSummary.total_count }} 条</span>
            </header>
            <div class="profile-table-wrap usage-table-wrap" :aria-busy="busy">
              <table v-if="busy || visibleUsage.length" class="usage-table">
                <thead>
                  <tr>
                    <th scope="col">时间</th>
                    <th scope="col">模型</th>
                    <th scope="col" class="profile-number">输入 Token</th>
                    <th scope="col" class="profile-number">输出 Token</th>
                    <th scope="col" class="profile-number">消耗积分</th>
                    <th scope="col">状态</th>
                  </tr>
                </thead>
                <tbody v-if="busy" class="profile-skeleton-rows" aria-hidden="true">
                  <tr v-for="row in usagePageSize" :key="row">
                    <td v-for="column in 6" :key="column"><span class="profile-skeleton"></span></td>
                  </tr>
                </tbody>
                <tbody v-else>
                  <tr v-for="item in visibleUsage" :key="item.id">
                    <td>{{ formatDate(item.created_at) }}</td>
                    <td class="profile-model" :title="item.model">{{ item.model || '未知模型' }}</td>
                    <td class="profile-number">{{ formatTokenCount(item.input_tokens) }}</td>
                    <td class="profile-number">{{ formatTokenCount(item.output_tokens) }}</td>
                    <td class="profile-number profile-amount" :title="consumedPoints(item)">{{ consumedPoints(item, formatCompactPoints) }}</td>
                    <td><span class="profile-status" :data-status="item.status">{{ usageStatus(item.status) }}</span></td>
                  </tr>
                </tbody>
              </table>
              <p v-else-if="!error" class="profile-empty">所选日期内暂无积分消耗记录</p>
            </div>
            <nav v-if="totalUsagePages > 1" class="usage-pagination" aria-label="积分消耗明细分页">
              <button class="profile-button" type="button" :disabled="busy || usagePage <= 1" @click="showCachedUsagePage(usagePage - 1)"><Icon icon="lucide:chevron-left" width="14" height="14" aria-hidden="true" />上一页</button>
              <span>第 {{ usagePage }} / {{ totalUsagePages }} 页</span>
              <button class="profile-button" type="button" :disabled="busy || !canAdvanceUsage" @click="nextUsagePage">下一页<Icon icon="lucide:chevron-right" width="14" height="14" aria-hidden="true" /></button>
            </nav>
          </section>
        </template>

        <section v-else class="profile-orders" aria-label="充值订单" :aria-busy="busy">
          <div v-if="busy || orders.length" class="profile-table-wrap">
            <table class="orders-table">
              <thead>
                <tr>
                  <th scope="col">时间</th>
                  <th scope="col">订单</th>
                  <th scope="col" class="profile-number">积分</th>
                  <th scope="col" class="profile-number">金额</th>
                  <th scope="col">状态</th>
                  <th scope="col"><span class="sr-only">操作</span></th>
                </tr>
              </thead>
              <tbody v-if="orders.length">
                <tr v-for="item in orders" :key="item.out_trade_no">
                  <td>{{ formatDate(item.created_at) }}</td>
                  <td>
                    <strong>{{ item.product_name }}</strong>
                    <small class="profile-order-number">{{ item.out_trade_no }}</small>
                  </td>
                  <td class="profile-number" :title="formatConsumedPoints(item.api_count)">{{ formatCompactPoints(item.api_count) }}</td>
                  <td class="profile-number profile-amount">¥{{ Number(item.amount).toFixed(2) }}</td>
                  <td><span class="profile-status" :data-status="item.status">{{ orderStatus(item.status) }}</span></td>
                  <td><button v-if="item.status === 'pending'" type="button" class="profile-text-button" :disabled="paying === item.out_trade_no" @click="continuePayment(item)">{{ paying === item.out_trade_no ? '打开中…' : '继续支付' }}</button></td>
                </tr>
              </tbody>
              <tbody v-if="busy" class="profile-skeleton-rows" aria-hidden="true">
                <tr v-for="row in 5" :key="row">
                  <td v-for="column in 6" :key="column"><span class="profile-skeleton"></span></td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else-if="!error" class="profile-empty profile-empty-with-icon">
            <Icon icon="lucide:receipt-text" width="23" height="23" aria-hidden="true" />
            <p>还没有充值订单</p>
          </div>
          <div v-if="nextOrderCursor && !busy" class="profile-more">
            <button type="button" class="profile-button" @click="load(false)">加载更多</button>
          </div>
        </section>
      </template>

      <section v-else class="profile-panel profile-empty profile-empty-with-icon">
        <Icon icon="lucide:circle-user-round" width="28" height="28" aria-hidden="true" />
        <p>登录后查看积分和订单。</p>
        <button class="profile-button primary" type="button" @click="openLoginDialog">登录</button>
      </section>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { Blobatar } from '@blobatar/vue'
import { Icon } from '@iconify/vue/offline'
import SegmentedControl from '../components/ui/SegmentedControl.vue'
import WorkspaceHeading from './WorkspaceHeading.vue'
import { authRevision, authUser, fetchAuthUser, isLoggedIn, logoutAuth, openLoginDialog, userDisplayName } from '../services/app/auth'
import { consumedPoints, formatCompactPoints, formatConsumedPoints, getDailyPointsUsage, getPointsHistory, type PointsHistory, type PointsSummary, type PointsUsage } from '../services/app/accountHistory'
import { getRechargeOrders, openRechargeCheckout, openRechargeDialog, type RechargeOrder } from '../services/app/recharge'
import ProfileDatePicker from './profile/ProfileDatePicker.vue'
import ProfileUsageCharts from './profile/ProfileUsageCharts.vue'
import { offsetDays, recentUsageDates, usageDate, usageDateKey, type UsageDateRange } from './profile/usageDates'

const certificationStatus = computed(() => {
  switch (authUser.value?.status) {
    case 'verified': return '已认证'
    case 'pending': return '审核中'
    case 'banned': return '已限制'
    default: return '未认证'
  }
})

const avatarSeed = computed(() => {
  const user = authUser.value
  const identity = user && user.id > 0 ? user.id : user?.nickname?.trim()
  return `ze-user-${identity || 'guest'}`
})
const balancePoints = computed(() => formatCompactPoints(authUser.value?.api_call_count))
const profileTabs = [
  { value: 'usage', label: '积分消耗' },
  { value: 'orders', label: '充值订单' },
] as const
const profileTabIcons = {
  usage: 'lucide:chart-no-axes-column-increasing',
  orders: 'lucide:receipt-text',
}
const tab = ref<(typeof profileTabs)[number]['value']>('usage')
const orders = ref<RechargeOrder[]>([])
const busy = ref(false), error = ref(''), nextOrderCursor = ref(''), sharedBalance = ref(false), paying = ref('')
const usagePresets = [7, 30] as const
const usagePageSize = 8
const usagePage = ref(1)
const usagePages = ref<PointsHistory[]>([])
const usageSummary = ref<PointsSummary | null>(null)
const currentUsagePage = computed(() => usagePages.value[usagePage.value - 1])
const visibleUsage = computed(() => currentUsagePage.value?.requests ?? [])
const canAdvanceUsage = computed(() => usagePage.value < usagePages.value.length || Boolean(currentUsagePage.value?.next_cursor))
const totalUsagePages = computed(() => {
  const lastPage = usagePages.value.at(-1)
  if (!lastPage?.next_cursor) return Math.max(1, usagePages.value.length)
  return Math.max(usagePages.value.length + 1, Math.ceil((usageSummary.value?.total_count ?? 0) / usagePageSize))
})
const activePreset = ref<7 | 30 | null>(30)
const todayKey = ref(usageDateKey(new Date()))
const usageRange = ref<UsageDateRange>(recentUsageDates(30))
const dailyUsage = reactive({ range: recentUsageDates(365), totals: null as PointsSummary['by_day'] | null, loading: false, error: false })
let dailyController: AbortController | undefined
let controller: AbortController | undefined, generation = 0, disposed = false
let retryFromStart = true
const tokenCountFormat = new Intl.NumberFormat('zh-CN')
const formatTokenCount = (value?: number) => value == null || !Number.isFinite(Number(value)) ? '—' : tokenCountFormat.format(value)
const formatDate = (value?: string | null) => {
  const date = new Date(value || '')
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '—'
}
const usageStatus = (status: PointsUsage['status']) => ({ completed: '已完成', refunded: '已退回', reserved: '处理中', uncertain: '待核对' })[status] || '待核对'
const orderStatus = (status: RechargeOrder['status']) => ({ pending: '待支付', paid: '已支付', refunded: '已退款', expired: '已过期', failed: '未完成' })[status] || '待核对'

function setUsageDate(edge: keyof UsageDateRange, date: string) {
  if (usageRange.value[edge] === date) return
  activePreset.value = null
  usageRange.value = { ...usageRange.value, [edge]: date }
  void load()
}

function setUsagePreset(days: 7 | 30) {
  activePreset.value = days
  const range = recentUsageDates(days)
  todayKey.value = range.end
  usageRange.value = range
  void load()
}

function showCachedUsagePage(page: number) {
  error.value = ''
  usagePage.value = page
}

function nextUsagePage() {
  if (busy.value) return
  if (usagePage.value < usagePages.value.length) showCachedUsagePage(usagePage.value + 1)
  else if (currentUsagePage.value?.next_cursor) void load(false)
}

function clearHistory() {
  usagePage.value = 1
  usagePages.value = []
  usageSummary.value = null
  orders.value = []
  nextOrderCursor.value = ''
  sharedBalance.value = false
}

async function load(reset = true) {
  if (disposed || !isLoggedIn.value || !authUser.value?.id || (!reset && busy.value)) return
  controller?.abort()
  controller = new AbortController()
  const signal = controller.signal, run = ++generation, owner = authUser.value.id, revision = authRevision.value, kind = tab.value
  const current = () => !disposed && !signal.aborted && run === generation && authUser.value?.id === owner && authRevision.value === revision
  if (reset) clearHistory()
  busy.value = true
  error.value = ''
  try {
    if (kind === 'usage') {
      const cursor = usagePages.value.at(-1)?.next_cursor || ''
      const page = await getPointsHistory(signal, {
        from: usageDate(usageRange.value.start),
        until: offsetDays(usageDate(usageRange.value.end), 1),
        limit: usagePageSize,
        cursor,
      })
      if (!current()) return
      if (reset) {
        if (!page.summary) throw new Error('积分统计暂时不可用，请重试')
        usageSummary.value = page.summary
      }
      sharedBalance.value = page.shared_dorm_balance
      if (cursor && page.next_cursor === cursor) throw new Error('积分流水分页未能继续，请重试')
      usagePages.value.push(page)
      usagePage.value = usagePages.value.length
    } else {
      const page = await getRechargeOrders(signal, nextOrderCursor.value, 20)
      if (!current()) return
      orders.value.push(...page.orders.filter(item => !orders.value.some(old => old.out_trade_no === item.out_trade_no)))
      nextOrderCursor.value = page.next_cursor || ''
    }
  } catch (reason) {
    if (current()) {
      retryFromStart = reset
      error.value = reason instanceof Error ? reason.message : '暂时无法获取记录，请重试'
    }
  } finally { if (current()) busy.value = false }
}
function reset() {
  controller?.abort()
  generation++
  busy.value = false
  error.value = ''
  if (isLoggedIn.value && authUser.value?.id) void load()
  else clearHistory()
}
async function loadDailyUsage() {
  const owner = authUser.value?.id, revision = authRevision.value
  if (disposed || !isLoggedIn.value || !owner || dailyController || tab.value !== 'usage') return
  const request = new AbortController()
  dailyController = request
  const current = () => dailyController === request && isLoggedIn.value && authUser.value?.id === owner && authRevision.value === revision
  dailyUsage.range = recentUsageDates(365)
  dailyUsage.loading = true
  dailyUsage.error = false
  try {
    const totals = await getDailyPointsUsage(request.signal, {
      from: usageDate(dailyUsage.range.start),
      until: offsetDays(usageDate(dailyUsage.range.end), 1),
    })
    if (current()) dailyUsage.totals = totals
  } catch {
    if (current()) {
      dailyUsage.totals = null
      dailyUsage.error = true
    }
  } finally {
    if (dailyController === request) {
      dailyController = undefined
      dailyUsage.loading = false
    }
  }
}

function reload() {
  if (!isLoggedIn.value) return
  todayKey.value = usageDateKey(new Date())
  void fetchAuthUser().catch(() => {})
  void load()
  if (dailyUsage.range.end !== todayKey.value) void loadDailyUsage()
}
function refresh() {
  reload()
  void loadDailyUsage()
}
async function continuePayment(order: RechargeOrder) {
  if (paying.value || !isLoggedIn.value) return
  paying.value = order.out_trade_no
  try { await openRechargeCheckout(order.pay_link) }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '打开支付页面失败' }
  finally { paying.value = '' }
}
watch([authRevision, () => authUser.value?.id, isLoggedIn], () => {
  reset()
  dailyController?.abort()
  dailyController = undefined
  dailyUsage.totals = null
  dailyUsage.error = false
  dailyUsage.loading = false
  void loadDailyUsage()
})
watch(tab, () => {
  reset()
  if (!dailyUsage.totals || dailyUsage.range.end !== usageDateKey(new Date())) void loadDailyUsage()
})
onMounted(() => { refresh(); window.addEventListener('focus', reload); window.addEventListener('recharge-confirmed', reload) })
onUnmounted(() => {
  disposed = true
  controller?.abort()
  dailyController?.abort()
  dailyController = undefined
  generation++
  window.removeEventListener('focus', reload)
  window.removeEventListener('recharge-confirmed', reload)
})
</script>

<style scoped>
.profile-page {
  --profile-surface: var(--bg-secondary);
  --profile-muted: var(--text-tertiary);
  --profile-inactive: color-mix(in srgb, var(--text-secondary) 90%, white);
  --profile-accent: #cb4b00;
  --profile-accent-hover: #b94100;
  --profile-chart-accent: color-mix(in srgb, var(--color-primary) 65%, var(--profile-muted));
  --profile-line: color-mix(in srgb, var(--text-primary) 9%, transparent);
  --profile-control: color-mix(in srgb, var(--text-primary) 5%, var(--profile-surface));
  --profile-hover: color-mix(in srgb, var(--text-primary) 9%, var(--profile-surface));
  height: 100%;
  overflow: auto;
  scrollbar-gutter: stable;
  color: var(--text-primary);
}

[data-theme="dark"] .profile-page {
  color-scheme: dark;
  --profile-line: color-mix(in srgb, var(--text-primary) 13%, transparent);
  background: var(--bg-primary);
}

.profile-content {
  box-sizing: border-box;
  max-width: 850px;
  margin: 0 auto;
  padding: 32px 38px 44px;
}

.profile-account, .profile-identity, .profile-balance {
  display: flex;
  align-items: center;
}

.profile-content > .profile-header {
  padding-inline: 0;
  margin-bottom: 19px;
}

.profile-actions,
.profile-account-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.profile-actions {
  justify-content: flex-end;
}

.profile-account {
  justify-content: space-between;
  gap: 24px;
  padding: 9px 0 21px;
  border-bottom: 1px solid var(--profile-line);
}

.profile-identity { min-width: 0; gap: 15px; }
.profile-avatar { flex: none; }
.profile-identity-text { min-width: 0; }

.profile-identity h2 {
  overflow: hidden;
  margin: 0 0 6px;
  font-size: 19px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.profile-identity p, .profile-points > span, .profile-description {
  margin: 0;
  color: var(--profile-muted);
  font-size: 12px;
}

.profile-balance {
  flex: none;
  gap: 12px;
}

.profile-points {
  display: flex;
  align-items: baseline;
  gap: 8px;
  white-space: nowrap;
}

.profile-points strong {
  font-size: 20px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.profile-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 34px;
  padding: 0 13px;
  border: 0;
  border-radius: 9px;
  background: var(--profile-control);
  color: var(--text-primary);
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  font-weight: 550;
  white-space: nowrap;
  transition: background-color 150ms, color 150ms;
}

.profile-button:hover:not(:disabled) { background: var(--profile-hover); }

.profile-button.primary {
  padding-inline: 16px;
  background: var(--profile-accent);
  color: #fff;
  font-weight: 650;
}

.profile-button.primary:hover { background: var(--profile-accent-hover); }

.profile-button.profile-recharge {
  --profile-accent: var(--recharge-button-bg);
  --profile-accent-hover: var(--recharge-button-hover-bg);
  min-height: 28px;
  padding-inline: 12px;
  border-radius: 999px;
}

.profile-refresh { background: var(--profile-surface); }

.profile-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin: 21px 0 15px;
}

.profile-tabs {
  --segmented-padding: 4px;
  --segmented-radius: 999px;
  --segmented-background: color-mix(in srgb, var(--text-primary) 6%, var(--bg-primary));
  --segmented-color: var(--profile-muted);
  --segmented-option-height: 34px;
  --segmented-option-padding: 0 13px;
  --segmented-font-size: 13px;
  --segmented-font-weight: 550;
  --segmented-selected-font-weight: 650;
  --segmented-shadow: 0 1px 3px color-mix(in srgb, black 9%, transparent);
}

.usage-filters, .usage-presets, .usage-dates {
  display: flex;
  align-items: center;
  gap: 8px;
}

.usage-filters { column-gap: 12px; }

.usage-presets .profile-button[aria-pressed="false"] {
  color: var(--profile-inactive);
  background: transparent;
  box-shadow: none;
}

.usage-presets .profile-button[aria-pressed="true"] {
  background: var(--profile-control);
}

.usage-dates.is-inactive { color: var(--profile-inactive); }
.usage-date-separator { color: var(--profile-inactive); }

.profile-description { margin: -4px 0 13px; }

.profile-panel {
  overflow: hidden;
  border: 1px solid var(--profile-line);
  border-radius: 15px;
  background: var(--profile-surface);
}

.usage-details { margin-top: 15px; }

.profile-panel-header, .usage-pagination {
  display: flex;
  align-items: center;
  padding: 10px 15px;
  color: var(--profile-muted);
  font-size: 12px;
}

.profile-panel-header { justify-content: space-between; min-height: 29px; padding-inline: 1px; }

.profile-panel-header h2 {
  margin: 0;
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 650;
}

.profile-table-wrap { overflow-x: auto; }
.usage-table-wrap { max-height: 396px; overflow-y: auto; }

table {
  width: 100%;
  min-width: 664px;
  border-collapse: separate;
  border-spacing: 0 2px;
  text-align: left;
  font-size: 13px;
}

th, td {
  box-sizing: border-box;
  padding: 11px 14px;
}

th:first-child, td:first-child { border-radius: 9px 0 0 9px; }
th:last-child, td:last-child { border-radius: 0 9px 9px 0; }

th {
  background: var(--profile-control);
  color: var(--profile-muted);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.usage-table { table-layout: fixed; }
.usage-table th, .usage-table td { height: 40px; padding-block: 0; white-space: nowrap; }
.usage-table thead { position: sticky; top: 0; z-index: 1; background: var(--profile-surface); }
.usage-table th:first-child { width: 150px; }
.usage-table th:nth-child(3), .usage-table th:nth-child(4) { width: 94px; }
.usage-table th:nth-child(5) { width: 100px; }
.usage-table th:last-child { width: 94px; }

tbody tr:not(:hover) + tr:not(:hover) {
  background: linear-gradient(var(--profile-line) 0 0) center top / calc(100% - 28px) 1px no-repeat;
}
tbody:not(.profile-skeleton-rows) tr:hover td { background: var(--profile-control); }
td:first-child { color: var(--profile-muted); font-size: 12px; white-space: nowrap; }

.profile-model, .usage-table td.profile-number {
  overflow: hidden;
  text-overflow: ellipsis;
}

.profile-model, .orders-table td strong { font-weight: 550; }

.profile-number {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.profile-amount { font-weight: 650; }

.profile-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--status-color, var(--profile-muted)) 12%, var(--profile-surface));
  color: var(--text-primary);
  font-size: 11px;
  line-height: 1.25;
  white-space: nowrap;
}

.profile-status::before {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--status-color, var(--profile-muted));
  content: '';
}

.profile-status[data-status="completed"], .profile-status[data-status="paid"] { --status-color: var(--color-success); }
.profile-status[data-status="pending"], .profile-status[data-status="uncertain"], .profile-status[data-status="reserved"] { --status-color: var(--color-warning); }
.profile-status[data-status="failed"] { --status-color: var(--color-error); }

.orders-table td:nth-child(2) { min-width: 152px; }
.orders-table td:last-child { text-align: right; }

.profile-order-number {
  display: block;
  margin-top: 4px;
  color: var(--profile-muted);
  font-size: 11px;
  overflow-wrap: anywhere;
  user-select: text;
}

.profile-empty {
  display: grid;
  min-height: 112px;
  margin: 0;
  padding: 20px;
  place-content: center;
  text-align: center;
  color: var(--profile-muted);
  font-size: 13px;
}

.profile-empty-with-icon { gap: 11px; min-height: 158px; justify-items: center; }
.profile-empty-with-icon p { margin: 0; }

.profile-error {
  margin: 0 0 15px;
  padding: 9px 12px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--color-error) 10%, var(--profile-surface));
  color: var(--text-primary);
  font-size: 13px;
}

.profile-text-button {
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--text-accent);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.profile-text-button:hover:not(:disabled) { text-decoration: underline; }
.profile-error .profile-text-button { margin-inline-start: 10px; }

.profile-more, .usage-pagination {
  display: flex;
  justify-content: flex-end;
  gap: 9px;
  margin-inline: 14px;
  padding: 8px 1px;
  border-top: 1px solid var(--profile-line);
  font-variant-numeric: tabular-nums;
}

.profile-more { justify-content: center; }

.usage-pagination {
  --profile-control: transparent;
  --profile-hover: transparent;
}

.profile-button:disabled { opacity: .55; cursor: default; }
.usage-pagination .profile-button:disabled { color: var(--profile-inactive); opacity: 1; }
.profile-page button:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }

.profile-page :deep(.profile-skeleton) {
  display: block;
  background: color-mix(in srgb, var(--text-primary) 8%, var(--profile-surface));
  border-radius: 5px;
  animation: profile-skeleton-pulse 1.7s ease-in-out infinite;
}

.profile-skeleton-rows td { height: 40px; }
.profile-skeleton-rows span { width: 70%; max-width: 116px; height: 11px; }
.profile-skeleton-rows tr:nth-child(even) span { width: 52%; }
.profile-skeleton-rows td:nth-child(n + 3):nth-child(-n + 5) span { margin-inline-start: auto; }

@keyframes profile-skeleton-pulse { 50% { opacity: .48; } }

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .profile-button { transition: none; }
  .profile-page :deep(.profile-skeleton) { animation: none; }
}
</style>
