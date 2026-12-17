<template>
  <div class="user-entry" data-tauri-drag-region-exclude>
    <button
      class="user-chip"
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
        class="user-avatar"
        :name="avatarSeed"
        :size="28"
        background="circle"
        animate="always"
        aria-hidden="true"
      />
      <span v-else class="user-avatar user-avatar-guest">
        <svg class="user-avatar-icon" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path d="M512 447.223c-88.224 0-160-71.776-160-160s71.776-160 160-160c88.225 0 160 71.776 160 160s-71.775 160-160 160z m0-256c-52.935 0-96 43.065-96 96s43.065 96 96 96 96-43.065 96-96-43.065-96-96-96zM454.901 870.594c-96.594 0-184.933-3.802-231.263-49.955C203.308 800.386 193 774.164 193 742.701c0-31.629 10.247-62.812 30.457-92.686 17.978-26.573 42.908-50.741 74.098-71.833C359.256 536.46 437.418 512.53 512 512.53c74.55 0 152.55 23.943 214.002 65.691 31.05 21.094 55.861 45.273 73.746 71.867C819.822 679.937 830 711.096 830 742.701c0 31.552-10.317 57.827-30.664 78.097-50.714 50.521-151.822 50.128-258.88 49.723a7395.45 7395.45 0 0 0-56.914-0.001c-9.605 0.037-19.163 0.074-28.641 0.074zM512 806.447c9.567 0 19.149 0.037 28.701 0.073 49.52 0.191 96.284 0.37 135.808-4.396 38.418-4.633 64.546-13.604 77.659-26.668 5.079-5.06 11.832-13.96 11.832-32.755 0-38.089-27.688-78.744-75.963-111.54C638.933 596.442 574.04 576.53 512 576.53c-126.309 0-255 83.862-255 166.171 0 18.675 6.738 27.547 11.807 32.596 32.045 31.922 128.975 31.55 214.491 31.224 9.556-0.037 19.139-0.074 28.702-0.074z" fill="currentColor"/>
        </svg>
      </span>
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
  border: 1px solid color-mix(in srgb, var(--border-primary, #d2d2d7) 72%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-secondary, #fff) 82%, transparent);
  color: var(--text-primary, #2d3748);
  cursor: pointer;
}

.user-chip:hover {
  background: color-mix(in srgb, var(--text-primary, #2d3748) 6%, var(--bg-secondary, #fff));
}

.user-chip:active {
  transform: scale(0.97);
}

.user-avatar {
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
}

.user-avatar-guest {
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, #f5b942 22%, var(--bg-secondary, #fff));
  color: #8a5a00;
}

.user-avatar-icon {
  width: 18px;
  height: 18px;
  display: block;
}


:global([data-theme="dark"]) .user-chip {
  border-color: color-mix(in srgb, var(--border-primary, #3d3d3f) 88%, transparent);
  background: color-mix(in srgb, var(--bg-tertiary, #3a3a3c) 82%, transparent);
}

:global([data-theme="dark"]) .user-chip:hover {
  background: color-mix(in srgb, var(--bg-tertiary, #3a3a3c) 96%, transparent);
}

:global([data-theme="dark"]) .user-avatar-guest {
  background: color-mix(in srgb, #f5d08a 20%, var(--bg-tertiary, #3a3a3c));
  color: #f0c674;
}

.user-chip[aria-current="page"] { background: var(--nav-item-bg-active); }

.user-chip:focus-visible { outline: 2px solid var(--color-primary, #2563eb); outline-offset: 2px; }
</style>
