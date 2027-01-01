<template>
  <Teleport to="body">
    <Transition name="context-menu-pop">
      <div
        v-if="visible"
        ref="menuRef"
        class="context-menu" role="menu"
        :class="menuClass"
        :style="{ maxHeight: `min(${maxHeight}px, 100vh - 20px)` }"
        @click.stop
        @pointerdown.stop
        @mousedown.prevent
      >
        <div class="context-menu-body">
          <!-- 菜单头部（可选） -->
          <div v-if="header" class="menu-header">
            {{ header }}
          </div>
          <div v-if="header" class="menu-divider"></div>
          
          <!-- 菜单项 -->
          <template v-for="item in menuItems" :key="item.id || item.label">
            <!-- 分隔线 -->
            <div v-if="item.type === 'divider'" class="menu-divider"></div>
            
            <!-- 标题项 -->
            <div v-else-if="item.type === 'header'" class="menu-header">
              {{ item.label }}
            </div>
            
            <!-- 普通菜单项 -->
            <div 
              v-else
              class="menu-item" role="menuitem"
              :tabindex="item.disabled ? -1 : 0" :aria-disabled="Boolean(item.disabled)" :title="item.title" :aria-label="item.ariaLabel"
              @keydown.enter.prevent="handleItemClick(item)" @keydown.space.prevent="handleItemClick(item)"
              :class="{ 
                disabled: item.disabled, 
                danger: item.danger 
              }"
              @click="handleItemClick(item)"
            >
              <!-- 图标 -->
              <div v-if="item.icon" class="menu-icon" aria-hidden="true">
                <!-- SVG 图标 -->
                <svg 
                  v-if="typeof item.icon === 'object' && item.icon.type === 'svg'" 
                  width="16" 
                  height="16" 
                  :viewBox="item.icon.viewBox || '0 0 24 24'" 
                  fill="none" 
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path 
                    v-for="(path, index) in item.icon.paths" 
                    :key="`path-${index}`"
                    :d="path.d"
                    :fill="path.fill || 'none'"
                    :stroke="path.stroke || 'currentColor'"
                    :stroke-width="path.strokeWidth || 2"
                  />
                  <rect 
                    v-for="(rect, index) in item.icon.rects" 
                    :key="`rect-${index}`"
                    :x="rect.x"
                    :y="rect.y"
                    :width="rect.width"
                    :height="rect.height"
                    :rx="rect.rx"
                    :ry="rect.ry"
                    :fill="rect.fill || 'none'"
                    :stroke="rect.stroke || 'currentColor'"
                    :stroke-width="rect.strokeWidth || 2"
                  />
                  <polyline 
                    v-for="(polyline, index) in item.icon.polylines" 
                    :key="`polyline-${index}`"
                    :points="polyline.points"
                    :fill="polyline.fill || 'none'"
                    :stroke="polyline.stroke || 'currentColor'"
                    :stroke-width="polyline.strokeWidth || 2"
                  />
                </svg>
                
                <!-- Emoji 图标 -->
                <span v-else-if="typeof item.icon === 'object' && item.icon.type === 'emoji'">{{ item.icon.content }}</span>
                
                <!-- 文本图标 -->
                <span v-else-if="typeof item.icon === 'object' && item.icon.type === 'text'">{{ item.icon.content }}</span>
                
                <Icon v-else-if="typeof item.icon === 'string' && item.icon.startsWith('lucide:')" :icon="item.icon" width="16" height="16" />
                <span v-else-if="typeof item.icon === 'string'">{{ item.icon }}</span>
              </div>
              
              <!-- 标签 -->
              <span v-if="item.label" class="menu-label">{{ item.label }}</span>
            </div>
          </template>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue/offline';
import { createExclusiveMenuId, useExclusiveMenuProp } from '../../composables/useExclusiveMenu';

export interface MenuIcon {
  type: 'svg' | 'emoji' | 'text'
  // SVG 图标属性
  viewBox?: string
  width?: number
  height?: number
  paths?: Array<{
    d: string
    fill?: string
    stroke?: string
    strokeWidth?: number
  }>
  polylines?: Array<{
    points: string
    fill?: string
    stroke?: string
    strokeWidth?: number
  }>
  rects?: Array<{
    x: number
    y: number
    width: number
    height: number
    rx?: number
    ry?: number
    fill?: string
    stroke?: string
    strokeWidth?: number
  }>
  // Emoji 图标属性
  emoji?: string
  // 文本图标属性
  text?: string
  // 通用内容属性
  content?: string
}

export interface MenuItem {
  id?: string;
  type?: 'item' | 'divider' | 'header';
  label?: string;
  ariaLabel?: string;
  title?: string;
  icon?: MenuIcon | string;
  disabled?: boolean;
  danger?: boolean;
  className?: string;
  shortcut?: string;
  action?: string;
  data?: any;
}

interface Props {
  visible: boolean;
  x: number;
  y: number;
  menuItems: MenuItem[];
  header?: string;
  maxHeight?: number;
  menuClass?: string;
  /** 从更多按钮打开时靠按钮右边缘对齐，右键菜单仍使用指针位置。 */
  anchor?: HTMLElement | null;
  /** 稳定互斥键；同键视为同一菜单，不同键同时只保留一个 */
  exclusiveKey?: string;
  /** 点击外部时仅关闭菜单，不触发底层控件的点击事件。 */
  consumeOutsideClick?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  maxHeight: 400
});

const emit = defineEmits<{
  'item-click': [item: MenuItem];
  close: [];
}>();

const menuId = props.exclusiveKey || createExclusiveMenuId('context');
useExclusiveMenuProp(menuId, () => props.visible, () => emit('close'));

const menuRef = ref<HTMLElement | null>(null);
let outsideBound = false;

const isInsideMenu = (event: Event) => {
  const el = menuRef.value;
  if (!el) return false;
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  if (path.includes(el)) return true;
  return event.target instanceof Node && el.contains(event.target);
};

const close = () => emit('close');

const onDocumentPointerDown = (event: Event) => {
  if (isInsideMenu(event)) return;
  if (event.type === 'pointerdown' && props.anchor && event.composedPath().includes(props.anchor)) return;
  // 普通点击留到 click 捕获阶段处理，避免先关闭菜单后仍触发底层模型的选择事件。
  if (props.consumeOutsideClick && event.type === 'pointerdown' && (event as PointerEvent).button === 0) return;
  close();
};

const onDocumentClick = (event: MouseEvent) => {
  if (!props.visible || !props.consumeOutsideClick || isInsideMenu(event)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  close();
};

const onKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    props.anchor?.focus({ preventScroll: true });
    close();
  }
};

const unbindOutside = () => {
  if (!outsideBound) return;
  outsideBound = false;
  document.removeEventListener('pointerdown', onDocumentPointerDown, true);
  window.removeEventListener('contextmenu', onDocumentPointerDown, true);
  document.removeEventListener('click', onDocumentClick, true);
  window.removeEventListener('keydown', onKeydown, true);
  window.removeEventListener('blur', close);
  window.removeEventListener('resize', close);
};

const bindOutside = () => {
  if (outsideBound) return;
  outsideBound = true;
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  // 先关闭旧菜单，再由文档或目标元素处理本次右键。
  window.addEventListener('contextmenu', onDocumentPointerDown, true);
  if (props.consumeOutsideClick) document.addEventListener('click', onDocumentClick, true);
  window.addEventListener('keydown', onKeydown, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
};

watch(menuRef, el => el ? bindOutside() : unbindOutside(), { flush: 'post' });

onUnmounted(unbindOutside);

// 处理菜单项点击
const handleItemClick = (item: MenuItem) => {
  if (item.disabled) return;
  emit('item-click', item);
};

// 按菜单实际尺寸避开窗口边缘，offsetWidth/Height 不受入场缩放影响。
watch(
  [menuRef, () => props.x, () => props.y, () => props.menuItems, () => props.header, () => props.maxHeight, () => props.anchor],
  ([el, x, y]) => {
    if (!el) return;
    const anchor = props.anchor?.getBoundingClientRect();
    if (anchor) {
      x = anchor.right - el.offsetWidth;
      y = anchor.bottom + 4;
      if (y + el.offsetHeight > window.innerHeight - 10) y = anchor.top - el.offsetHeight - 4;
    }
    const left = Math.min(x, window.innerWidth - el.offsetWidth - 10);
    const top = Math.min(y, window.innerHeight - el.offsetHeight - 10);
    el.style.left = `${Math.max(10, left)}px`;
    el.style.top = `${Math.max(10, top)}px`;
  },
  { flush: 'post' },
);
</script>

<style scoped>
.context-menu {
  position: fixed;
  z-index: 100000;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: max-content;
  min-width: min(160px, 100vw - 20px);
  max-width: calc(100vw - 20px);
  overflow: hidden;
  background: var(--bg-secondary, #fff);
  border: 1px solid var(--context-menu-divider-bg, rgb(0 0 0 / 8%));
  border-radius: 14px;
  box-shadow: 0 2px 4px -1px var(--context-menu-shadow, rgb(0 0 0 / 10%)),
              0 6px 16px -4px var(--context-menu-shadow, rgb(0 0 0 / 10%));
  font-size: 13px;
  user-select: none;
  transform-origin: top left;
}

.context-menu-body {
  padding: 6px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: inherit;
}

.context-menu-pop-leave-active {
  pointer-events: none;
}

.context-menu-pop-enter-active,
.context-menu-pop-leave-active {
  transition: opacity 0.14s ease, transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.context-menu-pop-enter-from,
.context-menu-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.96);
}

.context-menu-pop-enter-to,
.context-menu-pop-leave-from {
  opacity: 1;
  transform: translateY(0) scale(1);
}

.menu-header {
  padding: 6px 10px 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary, #86868b);
  overflow-wrap: anywhere;
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  min-height: 30px;
  padding: 5px 10px;
  line-height: 20px;
  border-radius: 9px;
  color: var(--text-primary, #1d1d1f);
  cursor: pointer;
  transition: background-color 120ms ease;
}

.menu-item:hover:not(.disabled) {
  background-color: var(--context-menu-item-hover-bg, #f7fafc);
}

.menu-item.disabled {
  color: var(--text-secondary, #86868b);
  cursor: not-allowed;
}

.menu-item.danger:not(.disabled) {
  color: var(--context-menu-danger-text, #dc2626);
}

.menu-item.danger:hover:not(.disabled) {
  background-color: var(--context-menu-danger-hover-bg, #fee2e2);
}

.menu-icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: currentColor;
}

.menu-label {
  min-width: 0;
  overflow-wrap: anywhere;
}

.menu-divider {
  height: 1px;
  background-color: var(--context-menu-divider-bg, rgb(0 0 0 / 8%));
  margin: 4px 5px;
}
</style>
