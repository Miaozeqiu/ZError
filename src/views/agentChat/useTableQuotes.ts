import { onScopeDispose, provide, shallowRef, watch, type InjectionKey, type Ref } from 'vue'
import type { SiteCourse } from '../../services/agent/siteCourses'

export const courseListKey: InjectionKey<() => SiteCourse[] | undefined> = Symbol('course-list')

type TableActions = {
  start: (event: PointerEvent, text: string) => void
  click: (event: MouseEvent, text: string) => void
}

export const tableQuoteKey: InjectionKey<TableActions> = Symbol('table-quote')

export function useTableQuotes(
  root: Ref<HTMLElement | null>,
  session: () => string | null | undefined,
  addQuote: (text: string) => void,
) {
  const drag = shallowRef<{ x: number; y: number; label: string; over: boolean }>()
  let cancel: (() => void) | undefined
  let ignoreClick = false

  // Keep this gesture inside the WebView. Native file drops belong to Tauri.
  function start(event: PointerEvent, text: string) {
    if (event.button !== 0 || !event.isPrimary || !text) return
    cancel?.()
    ignoreClick = false
    const handle = event.currentTarget as HTMLElement
    const { pointerId, clientX, clientY } = event
    handle.setPointerCapture?.(pointerId)
    const abort = new AbortController()
    const options = { signal: abort.signal }
    const overComposer = (e: PointerEvent) =>
      !!root.value?.querySelector('.composer-box')?.contains(document.elementFromPoint(e.clientX, e.clientY))
    const stop = () => {
      abort.abort()
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId)
      drag.value = undefined
      cancel = undefined
    }
    cancel = () => {
      ignoreClick = true
      stop()
    }
    window.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return
      if (!drag.value && Math.hypot(e.clientX - clientX, e.clientY - clientY) < 5) return
      ignoreClick = true
      drag.value = {
        x: Math.max(8, Math.min(e.clientX + 12, window.innerWidth - 240)),
        y: Math.max(8, Math.min(e.clientY + 12, window.innerHeight - 44)),
        label: text.slice(0, 80),
        over: overComposer(e),
      }
    }, options)
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return
      const dropped = drag.value && overComposer(e)
      stop()
      if (dropped) addQuote(text)
    }, options)
    handle.addEventListener('lostpointercapture', cancel, options)
    window.addEventListener('pointercancel', e => {
      if (e.pointerId === pointerId) cancel?.()
    }, options)
    window.addEventListener('blur', cancel, options)
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') cancel?.()
    }, options)
  }

  provide(tableQuoteKey, {
    start,
    click(event, text) {
      if (text && (!ignoreClick || event.detail === 0)) addQuote(text)
    },
  })
  watch(session, () => cancel?.())
  onScopeDispose(() => cancel?.())
  return drag
}
