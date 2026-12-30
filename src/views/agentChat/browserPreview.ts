// WebView2 用整数物理像素定位。先对齐外框，再量内屏，避免两者在半像素处各自取整。
// 始终测量未偏移的按钮，反复同步不会累积偏差。
export function alignPreviewFrame(screen: HTMLElement | null, scale = window.devicePixelRatio || 1) {
  const frame = screen?.parentElement
  const slot = frame?.parentElement
  if (!screen || !frame || !slot) return
  const { left, top, width } = slot.getBoundingClientRect()
  if (!width) return
  const snap = (value: number) => Math.round(value * scale) / scale
  frame.style.left = `${snap(left) - left}px`
  frame.style.top = `${snap(top) - top}px`
  frame.style.width = `${snap(width)}px`

  // 内屏始终由 16:9 决定高度。只对齐外框底边，避免窄窗在 175% 时吞掉最后一行。
  const inner = screen.getBoundingClientRect()
  const stroke = snap(inner.top - frame.getBoundingClientRect().top)
  frame.style.height = `${snap(inner.height) + 2 * stroke}px`
}
