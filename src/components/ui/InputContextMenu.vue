<template>
  <UnifiedContextMenu
    :visible="!!menu"
    :x="menu?.x ?? 0"
    :y="menu?.y ?? 0"
    :menu-items="items"
    menu-class="global-input-context-menu"
    exclusive-key="global-input-context-menu"
    @item-click="applyAction"
    @close="menu = null"
  />
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef } from 'vue'
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import UnifiedContextMenu, { type MenuItem } from './UnifiedContextMenu.vue'

type TextField = HTMLInputElement | HTMLTextAreaElement
const inputTypes = new Set(['text', 'search', 'url', 'tel', 'password', 'email', 'number'])
const menu = shallowRef<{ target: TextField; x: number; y: number; start: number; end: number } | null>(null)

const items = computed<MenuItem[]>(() => {
  if (!menu.value) return []
  const { target, start, end } = menu.value
  return [
    { id: 'cut', label: '剪切', disabled: target.readOnly || start === end },
    { id: 'copy', label: '复制', disabled: start === end },
    { id: 'paste', label: '粘贴', disabled: target.readOnly },
    { id: 'select-all', label: '全选', disabled: !target.value },
  ]
})

const onContextMenu = (event: MouseEvent) => {
  const target = event.target
  if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement && inputTypes.has(target.type))
    || target.disabled) return

  event.preventDefault()
  // 重命名等输入框嵌在可右键的列表项里，只打开编辑菜单。
  event.stopPropagation()
  target.focus()
  // 键盘操作可能转移焦点，按打开菜单时的选区处理。
  menu.value = {
    target, x: event.clientX, y: event.clientY,
    start: target.selectionStart ?? 0, end: target.selectionEnd ?? 0,
  }
}

const applyAction = async ({ id, disabled }: MenuItem) => {
  if (!menu.value || disabled) return
  const { target, start, end } = menu.value
  menu.value = null
  if (target.disabled || !target.isConnected) return
  target.focus()
  if (id === 'select-all') {
    target.select()
    return
  }
  const original = target.value
  let replacement: string
  try {
    if (id === 'copy' || id === 'cut') {
      if (start === end || (id === 'cut' && target.readOnly)) return
      await writeText(original.slice(start, end))
      if (id === 'copy') return
      replacement = ''
    } else if (id === 'paste' && !target.readOnly) {
      replacement = await readText()
      if (!replacement) return
    } else return
  } catch {
    // 剪贴板不可用时保留原始输入。
    return
  }
  if (target.readOnly || target.disabled || !target.isConnected || target.value !== original) return
  if (target.selectionStart == null) target.value = replacement
  else target.setRangeText(replacement, start, end, 'end')
  target.dispatchEvent(new Event('input', { bubbles: true }))
  target.dispatchEvent(new Event('change', { bubbles: true }))
}

onMounted(() => document.addEventListener('contextmenu', onContextMenu, true))
onUnmounted(() => document.removeEventListener('contextmenu', onContextMenu, true))
</script>
