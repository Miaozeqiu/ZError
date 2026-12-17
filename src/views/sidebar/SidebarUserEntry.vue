<template>
  <div class="user-entry" data-tauri-drag-region-exclude>
    <button
      class="user-chip"
      :class="{ 'user-chip--guest': !isLoggedIn }"
      type="button"
      title="个人中心"
      aria-label="个人中心"
      :aria-current="active ? 'page' : undefined"
      @click="emit('navigate', 'profile')"
      @pointerenter="lookAt('pointer')"
      @pointerleave="lookAt('rest')"
    >
      <Blobatar
        v-if="isLoggedIn"
        ref="avatar"
        :name="avatarSeed"
        :size="42"
        background="circle"
        animate="always"
        aria-hidden="true"
      />
      <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="1.85" stroke-linecap="round" aria-hidden="true">
        <circle cx="12" cy="8" r="4" />
        <path d="M4.5 20c.6-3.8 3.4-5.5 7.5-5.5s6.9 1.7 7.5 5.5" />
      </svg>
    </button>
    <RechargeDialog v-if="rechargeVisible" @close="rechargeVisible = false" />
  </div>
</template>

<script setup lang="ts">
import { Blobatar } from '@blobatar/vue'
import { useGaze } from '@blobatar/vue/gaze'
import 'blobatar/motion.css'
import 'blobatar/gaze.css'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { authUser, isLoggedIn, openLoginDialog } from '../../services/app/auth'
import RechargeDialog from '../../components/ui/RechargeDialog.vue'

const emit = defineEmits<{ navigate: [tab: string] }>()
defineProps<{ active?: boolean }>()
const rechargeVisible = ref(false)
const showRecharge = () => {
  if (!isLoggedIn.value) { openLoginDialog(); return }
  rechargeVisible.value = true
}
const avatar = ref<InstanceType<typeof Blobatar> | null>(null)
const { lookAt } = useGaze(avatar, { travel: 3, target: 'rest' })
const avatarSeed = computed(() => {
  const user = authUser.value
  // 使用与网站一致的种子，同一账号在两端生成同一头像。
  const identity = user && user.id > 0 ? user.id : user?.nickname?.trim()
  return `ze-user-${identity || 'guest'}`
})
onMounted(() => window.addEventListener('open-recharge', showRecharge))
onUnmounted(() => window.removeEventListener('open-recharge', showRecharge))

</script>

<style scoped>
.user-entry {
  position: relative;
  margin: 4px;
  flex: 0 0 auto;
  -webkit-app-region: no-drag;
}

.user-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
}

.user-chip:active {
  transform: scale(0.97);
}

.user-chip--guest {
  background: var(--nav-item-bg-active);
  color: var(--nav-item-text-hover);
}

.user-chip--guest:hover,
.user-chip--guest[aria-current="page"] {
  background: color-mix(in srgb, var(--text-primary) 13%, transparent);
  color: var(--nav-item-text-active);
}

.user-chip:focus-visible { outline: 2px solid var(--color-primary, #2563eb); outline-offset: 2px; }
</style>
