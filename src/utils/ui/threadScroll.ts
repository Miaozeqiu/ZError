import { prefersReducedMotion } from '../../services/ui/motion'

/** One owner for chat scroll writes. Native wheel/gesture movement is never animated here. */
export const createThreadScroll = (
  element: () => HTMLElement | null,
  onPinned: (pinned: boolean) => void,
) => {
  let following = true
  let direction = 0
  let lastTop: number | null = null
  let followFrame = 0
  let jumpFrame = 0
  let generation = 0
  let disposed = false
  const maximum = (pane: HTMLElement) => Math.max(0, pane.scrollHeight - pane.clientHeight)
  const position = (pane: HTMLElement) => Math.max(0, Math.min(maximum(pane), pane.scrollTop))
  // A pointer press pauses writes for native selection, even at the very end.
  // Only offer a jump when there is actually content below the viewport.
  const atBottom = (pane: HTMLElement) => maximum(pane) - pane.scrollTop <= 2
  const syncPinned = (pane: HTMLElement | null) => {
    onPinned(following || !pane || atBottom(pane))
  }
  const cancel = () => {
    generation++
    cancelAnimationFrame(followFrame)
    cancelAnimationFrame(jumpFrame)
    followFrame = jumpFrame = 0
  }
  const hold = () => { cancel(); direction = 0; following = false; syncPinned(element()) }
  const release = () => {
    const pane = element()
    if (!disposed && pane && direction === 0 && atBottom(pane)) {
      following = true
      lastTop = position(pane)
      syncPinned(pane)
    }
  }

  // WebKit can move the viewport before delivering wheel/scroll to JavaScript.
  // Check geometry before EVERY automatic write, including ResizeObserver work.
  const observe = () => {
    const pane = element()
    if (!pane || disposed) return
    const top = position(pane)
    const previous = lastTop == null ? top : Math.min(lastTop, maximum(pane))
    const moved = top - previous
    if (moved < -0.1) {
      cancel()
      following = false
    } else if (!following && direction > 0 && moved > 0.1 && atBottom(pane)) {
      following = true
    }
    lastTop = top
    syncPinned(pane)
  }
  const write = (top: number) => {
    const pane = element()
    if (!pane || disposed) return
    pane.scrollTop = top
    lastTop = position(pane)
  }
  const input = (delta: number) => {
    const pane = element()
    if (!Number.isFinite(delta) || !delta || !pane || maximum(pane) === 0) return
    cancel()
    direction = Math.sign(delta)
    // If the user takes over mid-jump, leave the remaining distance visible.
    if (delta < 0 || !atBottom(pane)) following = false
    // A downward input at the old bottom is not proof of returning to bottom.
    // Only subsequent, actual downward movement may re-enable following.
    observe()
  }
  // DOM 已完成布局时直接跟随，避免先绘制旧滚动位置。主动回到底部的动画仍由 jump 控制。
  const syncLayout = () => {
    observe()
    const pane = element()
    if (disposed || !following || jumpFrame || !pane) return
    if (followFrame) cancel()
    const bottom = maximum(pane)
    if (pane.scrollTop < bottom) write(bottom)
  }
  const changed = () => {
    observe()
    if (disposed || !following || followFrame || jumpFrame) return
    const revision = generation
    followFrame = requestAnimationFrame(() => {
      if (revision !== generation) return
      followFrame = 0
      syncLayout()
    })
  }
  const jump = (animate = true) => {
    cancel()
    const pane = element()
    if (!pane || disposed) return
    direction = 0
    following = true
    syncPinned(pane)
    lastTop = position(pane)
    const start = lastTop
    if (!animate || prefersReducedMotion()) {
      write(maximum(pane))
      return
    }
    const revision = generation
    const started = performance.now()
    const tick = (now: number) => {
      if (revision !== generation) return
      jumpFrame = 0
      observe()
      const current = element()
      if (disposed || revision !== generation || !following || !current) return
      // 同一帧内点击发送时，rAF 的帧时间可能早于上面读取的 performance.now()。
      const progress = Math.max(0, Math.min(1, (now - started) / 240))
      write(start + (maximum(current) - start) * (1 - (1 - progress) ** 3))
      if (progress < 1) jumpFrame = requestAnimationFrame(tick)
    }
    jumpFrame = requestAnimationFrame(tick)
  }
  const reset = () => {
    cancel()
    direction = 0
    lastTop = null
    following = true
    onPinned(true)
    // The caller syncs layout after the new conversation's DOM commits.
  }
  return {
    input, observe, changed, syncLayout, jump, reset, hold, release,
    drag: () => { hold(); direction = 1 },
    dispose: () => { disposed = true; cancel() },
  }
}
