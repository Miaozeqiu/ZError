import { onScopeDispose, watch } from 'vue'

export const motionModes = ['on', 'system', 'reduced'] as const
export type MotionMode = typeof motionModes[number]

// Keep the preference on the app document. Embedded websites keep their own media queries.
export function useInterfaceMotion(readMode: () => MotionMode) {
  const root = document.documentElement
  watch(readMode, (mode, _, onCleanup) => {
    const system = mode === 'system' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined
    const apply = () => {
      root.dataset.motion = mode === 'reduced' || system?.matches ? 'reduced' : 'on'
    }
    apply()
    if (system) {
      system.addEventListener('change', apply)
      onCleanup(() => system.removeEventListener('change', apply))
    }
  }, { immediate: true, flush: 'sync' })
  onScopeDispose(() => { delete root.dataset.motion })
}

export function prefersReducedMotion() {
  return typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduced'
}
