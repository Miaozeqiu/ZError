<template>
  <Teleport to="body">
    <div v-if="visible" class="dialog-overlay dialog-overlay--vue" @click="handleOverlayClick">
      <div class="dialog-panel login-dialog-panel" @click.stop>
        <div class="dialog-header dialog-header--centered">
          <h3 class="dialog-title">登录 ZError</h3>
          <DialogCloseButton @click="close" />
        </div>

        <div class="dialog-body">
          <div class="login-layout">
            <div class="qr-col">
              <img class="qr-image" :src="wechatQr" alt="未耕之地公众号二维码" />
              <div class="qr-caption">微信扫码关注「未耕之地」</div>
            </div>
            <div class="code-col">
              <div class="verification-text">
                <span class="verification-label">{{ busy ? '正在生成验证码' : verificationCode ? '验证码已生成' : '验证码不可用' }}</span>
                <button v-if="!busy && !verificationCode" class="login-retry" type="button" @click="requestCode">重新获取验证码</button>
                <div v-else class="verification-code-container">
                  <span v-if="!busy && verificationCode" class="tooltip">{{ copyStatus }}</span>
                  <div
                    class="verification-code-wrapper"
                    :class="{ 'is-loading': busy }"
                    @click="!busy && copyCode()"
                    @mouseleave="!busy && resetCopyStatus()"
                  >
                    <Transition name="verification-code-reveal" mode="out-in">
                      <span
                        :key="busy ? 'loading' : (verificationCode || 'empty')"
                        class="verification-code"
                        :class="{ 'is-placeholder': busy || !verificationCode }"
                      >
                        {{ busy || !verificationCode ? '046582' : verificationCode }}
                      </span>
                    </Transition>
                  </div>
                </div>
                <div v-if="busy || verificationCode" class="code-timer-bar">
                  <div class="code-timer-progress" :style="{ width: `${codeTimerPercent}%` }"></div>
                </div>
              </div>
              <p class="hint">
                关注公众号 <strong>未耕之地</strong>，把这串 6 位验证码原样发给它。页面会自动登录。
              </p>
              <p v-if="statusText" role="status" class="status" :class="{ 'is-error': Boolean(error) }">{{ statusText }}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import DialogCloseButton from './DialogCloseButton.vue'
import { computed, onUnmounted, ref, watch } from 'vue'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import wechatQr from '../../assets/wechat-oa-qr.jpg'
import { pollWechatLogin, triggerWechatLogin } from '../../services/app/auth'

const props = defineProps<{
  visible: boolean
}>()

const emit = defineEmits<{
  close: []
  success: []
}>()

const verificationCode = ref('')
const busy = ref(false)
const error = ref('')
const copyStatus = ref('复制')
const CODE_LIFETIME_MS = 5 * 60 * 1000
const MAX_MISMATCHES = 3
let pending: AbortController | null = null
const codeTimerPercent = ref(100)
const codeIssuedAt = ref(0)
let pollTimer: ReturnType<typeof setTimeout> | null = null
let codeTimerRaf: number | null = null

const statusText = computed(() => {
  if (error.value) return error.value
  if (verificationCode.value) return '等待公众号确认…'
  return ''
})

const stopCodeTimer = () => {
  if (codeTimerRaf != null) {
    cancelAnimationFrame(codeTimerRaf)
    codeTimerRaf = null
  }
}

const startCodeTimer = (startTime: number) => {
  stopCodeTimer()
  const updateProgress = () => {
    const remaining = startTime + CODE_LIFETIME_MS - Date.now()
    if (remaining <= 0) {
      invalidateCode('验证码已过期，请重新获取。')
      return
    }
    codeTimerPercent.value = Math.min(100, remaining / CODE_LIFETIME_MS * 100)
    codeTimerRaf = requestAnimationFrame(updateProgress)
  }
  updateProgress()
}

const stopPolling = () => {
  pending?.abort()
  pending = null
  busy.value = false
  stopCodeTimer()
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

const invalidateCode = (message: string) => {
  stopPolling()
  verificationCode.value = ''
  error.value = message
}

const close = () => {
  stopPolling()
  emit('close')
}

const handleOverlayClick = (event: MouseEvent) => {
  const target = event.target as HTMLElement
  if (target.closest('button') || target.closest('input')) return
  close()
}

const resetCopyStatus = () => {
  copyStatus.value = '复制'
}

const copyCode = async () => {
  if (!verificationCode.value || busy.value) return
  try {
    await writeText(verificationCode.value)
    copyStatus.value = '复制成功'
  } catch {
    try {
      await navigator.clipboard.writeText(verificationCode.value)
      copyStatus.value = '复制成功'
    } catch {
      error.value = '复制失败，请手动抄写'
    }
  }
}

const tick = async (mismatches = 0) => {
  if (!props.visible || !verificationCode.value) return
  if (Date.now() - codeIssuedAt.value >= CODE_LIFETIME_MS) {
    invalidateCode('验证码已过期，请重新获取。')
    return
  }
  const request = new AbortController()
  pending = request
  try {
    const result = await pollWechatLogin(verificationCode.value, request.signal)
    if (request.signal.aborted) return
    if (result.loggedIn) {
      stopPolling()
      verificationCode.value = ''
      emit('success')
      emit('close')
      return
    }
    mismatches = 0
  } catch (err) {
    if (request.signal.aborted) return
    const message = err instanceof Error ? err.message : String(err)
    // 出口变化或服务端记录过期都会返回 IP mismatch。先用原码重试，禁止自动循环申请。
    mismatches = /IP mismatch/i.test(message) ? mismatches + 1 : 0
    if (mismatches >= MAX_MISMATCHES) {
      invalidateCode('网络出口可能已变化或验证码已过期，请检查网络后重新获取。')
      return
    }
  } finally {
    if (pending === request) pending = null
  }
  pollTimer = setTimeout(() => { void tick(mismatches) }, 1000)
}

const requestCode = async () => {
  if (!props.visible || busy.value) return
  stopPolling()
  const request = new AbortController()
  pending = request
  busy.value = true
  verificationCode.value = ''
  error.value = ''
  copyStatus.value = '复制'
  codeTimerPercent.value = 100
  try {
    const code = await triggerWechatLogin(request.signal)
    if (request.signal.aborted) return
    verificationCode.value = code
    codeIssuedAt.value = Date.now()
  } catch (err) {
    if (!request.signal.aborted) invalidateCode(err instanceof Error ? err.message : '申请验证码失败')
    return
  }
  pending = null
  busy.value = false
  startCodeTimer(codeIssuedAt.value)
  void tick()
}

watch(() => props.visible, (open) => {
  if (!open) return stopPolling()
  if (!verificationCode.value || Date.now() - codeIssuedAt.value >= CODE_LIFETIME_MS) {
    void requestCode()
  } else {
    startCodeTimer(codeIssuedAt.value)
    void tick()
  }
}, { immediate: true })

onUnmounted(stopPolling)
</script>

<style>
@import '../../styles/dialog.css';
</style>

<style scoped>
.login-dialog-panel {
  max-width: 520px;
}

.login-layout {
  display: grid;
  grid-template-columns: 168px 1fr;
  gap: 20px;
  align-items: start;
}

.qr-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.qr-image {
  width: 148px;
  height: 148px;
  object-fit: cover;
  border-radius: 12px;
  background: #fff;
}

.qr-caption {
  font-size: 12px;
  color: var(--text-secondary, #718096);
}

.code-col {
  min-width: 0;
}

.verification-text {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 12px;
}

.verification-label {
  font-size: 13px;
  color: var(--text-secondary, #718096);
}

.verification-code-container {
  position: relative;
  display: inline-block;
}

.login-retry {
  padding: 8px 14px;
  border: 0;
  border-radius: 8px;
  background: var(--bg-tertiary, #f4f4f5);
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
}

.login-retry:hover { background: var(--hover-bg, #e9e9eb); }

.verification-code-wrapper {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 4px 8px;
  min-width: 6ch;
  margin-left: -8px;
  border-radius: 8px;
  transition: background 0.2s;
}

.verification-code-wrapper:hover {
  background: rgba(246, 153, 82, 0.08);
}

.verification-code-wrapper.is-loading {
  cursor: default;
  pointer-events: none;
}

.verification-code-wrapper.is-loading:hover {
  background: transparent;
}

.verification-code {
  display: inline-block;
  padding: 3px 6px;
  font-size: 1.8rem;
  font-weight: 700;
  letter-spacing: 6px;
  min-width: 6ch;
  text-align: center;
  color: #f0a500;
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.verification-code-wrapper:hover .verification-code {
  color: #d4920a;
}

.verification-code.is-placeholder {
  color: transparent;
  background-image: linear-gradient(90deg, rgba(224, 178, 122, 0.45) 0%, rgba(246, 153, 82, 0.95) 50%, rgba(224, 178, 122, 0.45) 100%);
  background-size: 200% 100%;
  background-position: 100% 50%;
  -webkit-background-clip: text;
  background-clip: text;
  filter: blur(5px);
  animation: verification-code-loading 1.35s linear infinite;
}

.verification-code-reveal-enter-active,
.verification-code-reveal-leave-active {
  transition: filter 0.45s ease, opacity 0.45s ease, transform 0.45s ease;
}

.verification-code-reveal-enter-from,
.verification-code-reveal-leave-to {
  filter: blur(10px);
  opacity: 0;
  transform: scale(1.04);
}

.verification-code-reveal-enter-to,
.verification-code-reveal-leave-from {
  filter: blur(0);
  opacity: 1;
  transform: scale(1);
}

@keyframes verification-code-loading {
  from {
    filter: blur(6px);
    opacity: 0.55;
    background-position: 100% 50%;
  }
  to {
    filter: blur(3px);
    opacity: 0.95;
    background-position: -100% 50%;
  }
}

.code-timer-bar {
  width: 100%;
  max-width: 220px;
  height: 3px;
  background: color-mix(in srgb, var(--text-primary, #1d1d1f) 8%, transparent);
  border-radius: 2px;
  overflow: hidden;
}

.code-timer-progress {
  height: 100%;
  background: #f0a500;
  border-radius: 2px;
}

.tooltip {
  width: max-content;
  position: absolute;
  top: -30px;
  left: 50%;
  transform: translateX(-50%);
  padding: 0.3em 0.6em;
  opacity: 0;
  pointer-events: none;
  background: #333;
  color: #fff;
  border-radius: 8px;
  font-size: 12px;
  transition: opacity 0.4s cubic-bezier(0.23, 1, 0.32, 1), transform 0.4s cubic-bezier(0.23, 1, 0.32, 1);
  box-shadow: rgba(0, 0, 0, 0.25) 0 8px 15px;
}

.tooltip::before {
  position: absolute;
  content: "";
  height: 0.6em;
  width: 0.6em;
  bottom: -0.2em;
  left: 50%;
  transform: translate(-50%) rotate(45deg);
  background: #333;
}

.verification-code-container:hover .tooltip {
  opacity: 1;
  transform: translateX(-50%) translateY(-10px);
  animation: verification-code-shake 0.5s ease-in-out both;
}

@keyframes verification-code-shake {
  0% { rotate: 0; }
  25% { rotate: 7deg; }
  50% { rotate: -7deg; }
  75% { rotate: 1deg; }
  100% { rotate: 0; }
}

.hint,
.status {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary, #718096);
}

.status {
  margin-top: 10px;
}

.status.is-error {
  color: var(--color-error, #e11d48);
}

@media (max-width: 620px) {
  .login-layout {
    grid-template-columns: 1fr;
  }
}
</style>
