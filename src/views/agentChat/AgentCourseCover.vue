<template>
  <span class="course-cover" aria-hidden="true">
    <svg v-if="!loaded" viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
      <path d="M11 6C8.8 4.2 5.4 3.8 2.9 4.4a1.2 1.2 0 0 0-.9 1.2v12c0 .8.7 1.4 1.5 1.2 2.7-.5 5.4 0 7.5 1.3Z" opacity=".65" />
      <path d="M13 6c2.2-1.8 5.6-2.2 8.1-1.6.5.1.9.6.9 1.2v12c0 .8-.7 1.4-1.5 1.2a10 10 0 0 0-7.5 1.3Z" />
    </svg>
    <img v-if="url" :key="url" :src="url" :class="{ loaded }" alt="" loading="lazy" decoding="async"
      referrerpolicy="no-referrer" draggable="false" @load="loaded = true" @error="loaded = false" />
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { campusImageUrl } from '../../services/app/campus'

const props = defineProps<{ image?: string }>()
const loaded = ref(false)
const url = computed(() => campusImageUrl(props.image))
watch(url, () => { loaded.value = false })
</script>

<style scoped>
.course-cover {
  display: grid;
  place-items: center;
  position: relative;
  flex-shrink: 0;
  width: 64px;
  aspect-ratio: 1.6;
  overflow: hidden;
  border-radius: 6px;
  background: color-mix(in srgb, #819dc3 15%, var(--bg-secondary));
  color: color-mix(in srgb, #819dc3 74%, var(--text-secondary));
}

.course-cover::after {
  content: '';
  position: absolute;
  inset: 0;
  border: 1px solid color-mix(in srgb, var(--text-primary) 6%, transparent);
  border-radius: inherit;
}

img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
}

img.loaded { opacity: 1; }

@container (max-width: 320px) {
  .course-cover { width: 48px; }
}
</style>
