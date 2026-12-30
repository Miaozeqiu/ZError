<template>
  <Teleport to="body">
    <section ref="panel" class="quote-preview" role="dialog" aria-label="引用原文">
      <header>
        <span>引用原文</span>
        <button type="button" title="关闭" aria-label="关闭原文" @click="dismiss">
          <Icon icon="lucide:x" width="15" height="15" aria-hidden="true" />
        </button>
      </header>
      <blockquote ref="body" tabindex="0" dir="auto">{{ text }}</blockquote>
    </section>
  </Teleport>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { Icon } from '@iconify/vue/offline'

const props = defineProps<{ anchor: HTMLElement; text: string }>()
const emit = defineEmits<{ close: [] }>()
const panel = ref<HTMLElement>()
const body = ref<HTMLElement>()

const close = () => emit('close')
const dismiss = () => {
  close()
  props.anchor.querySelector('button')?.focus({ preventScroll: true })
}
const onOutside = (event: Event) => {
  if (event.target instanceof Node && (panel.value?.contains(event.target) || props.anchor.contains(event.target))) return
  close()
}
const onKey = (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return
  event.stopPropagation()
  dismiss()
}

onMounted(() => {
  const el = panel.value!
  const anchor = props.anchor.getBoundingClientRect()
  const above = anchor.top - el.offsetHeight - 8
  const top = above >= 12 ? above : anchor.bottom + 8
  el.style.top = Math.max(12, Math.min(top, innerHeight - el.offsetHeight - 12)) + 'px'
  el.style.left = Math.max(12, Math.min(anchor.left, innerWidth - el.offsetWidth - 12)) + 'px'
  body.value?.focus({ preventScroll: true })
  document.addEventListener('pointerdown', onOutside, true)
  document.addEventListener('focusin', onOutside, true)
  window.addEventListener('scroll', onOutside, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('resize', close)
  window.addEventListener('blur', close)
})
onUnmounted(() => {
  document.removeEventListener('pointerdown', onOutside, true)
  document.removeEventListener('focusin', onOutside, true)
  window.removeEventListener('scroll', onOutside, true)
  window.removeEventListener('keydown', onKey, true)
  window.removeEventListener('resize', close)
  window.removeEventListener('blur', close)
})
</script>

<style scoped>
.quote-preview {
  position: fixed;
  z-index: 99000;
  box-sizing: border-box;
  width: min(420px, 100vw - 24px);
  padding: 8px 8px 12px 14px;
  border: 1px solid var(--context-menu-divider-bg);
  border-radius: 14px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 2px 4px -1px var(--context-menu-shadow), 0 6px 16px -4px var(--context-menu-shadow);
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
  color: var(--text-secondary);
  font-size: 12px;
}

button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  padding: 0;
  cursor: pointer;
}

button:hover {
  background: var(--context-menu-item-hover-bg);
  color: var(--text-primary);
}

blockquote {
  margin: 0;
  padding-right: 6px;
  max-height: min(30vh, 240px);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.6;
  font-weight: 400;
  overflow-y: auto;
  overscroll-behavior: contain;
  user-select: text;
  outline: none;
  scrollbar-width: auto;
  scrollbar-color: auto;
}

blockquote::-webkit-scrollbar { width: 5px; }
blockquote::-webkit-scrollbar-track { background: transparent; }
blockquote::-webkit-scrollbar-thumb { background: var(--custom-scrollbar-thumb); border-radius: 4px; }
</style>
