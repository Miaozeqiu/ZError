import { defineAsyncComponent, h, type Component } from 'vue'

const pendingView = () => h('div', {
  class: 'workspace-panel workspace-loading',
  role: 'status',
}, '加载中…')

// Hover, idle time and the first render share the same import. Only rendering mounts the page.
export function defineWorkspace<T extends Component>(load: () => Promise<{ default: T }>) {
  let pending: Promise<T> | undefined
  const loader = () => pending ??= load().then(module => module.default).catch(error => {
    pending = undefined
    throw error
  })
  const view = defineAsyncComponent<T>({ loader, loadingComponent: pendingView, delay: 100 })
  return Object.assign(view, {
    // A failed speculative request must not prevent a later visit from trying again.
    preload: () => loader().then(() => undefined, () => undefined),
  })
}

export function warmWorkspaces(views: { preload: () => Promise<void> }[]) {
  let stopped = false
  let cancel: (() => void) | undefined
  let index = 0
  // Yield between imports so a click can start loading its own destination immediately.
  function schedule() {
    if (stopped || index >= views.length) return
    const next = () => {
      if (!stopped) void views[index++].preload().then(schedule)
    }
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(next, { timeout: 1500 })
      cancel = () => window.cancelIdleCallback(id)
    } else {
      const id = window.setTimeout(next, 150)
      cancel = () => window.clearTimeout(id)
    }
  }
  schedule()
  return () => {
    stopped = true
    cancel?.()
  }
}
