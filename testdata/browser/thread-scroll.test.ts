// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createThreadScroll } from '../../src/utils/ui/threadScroll'

describe('chat viewport ownership', () => {
  let pane: HTMLElement
  let height: number
  let top: number
  let pinned: boolean
  let scroll: ReturnType<typeof createThreadScroll>
  let now: number
  let frames: Map<number, FrameRequestCallback>
  let sequence: number
  let writes: number[]
  const advance = (count = 1) => {
    for (let i = 0; i < count; i++) {
      now += 16
      const callbacks = [...frames.values()]
      frames.clear()
      callbacks.forEach(callback => callback(now))
    }
  }
  beforeEach(() => {
    now = 0; sequence = 0; frames = new Map(); writes = []
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++sequence, callback); return sequence
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    height = 2000; top = 1600; pinned = true
    pane = document.createElement('div')
    Object.defineProperties(pane, {
      scrollHeight: { get: () => height }, clientHeight: { value: 400 },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(height - 400, value)); writes.push(top) } },
    })
    scroll = createThreadScroll(() => pane, value => { pinned = value })
    scroll.observe()
  })
  afterEach(() => { scroll.dispose(); delete document.documentElement.dataset.motion; vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('uses the app motion mode for return-to-bottom, even when Windows requests less motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    document.documentElement.dataset.motion = 'on'
    top = 800; scroll.observe(); scroll.jump()
    advance(2)
    expect(top).toBeGreaterThan(800)
    expect(top).toBeLessThan(1600)
    document.documentElement.dataset.motion = 'reduced'
    scroll.jump()
    expect(top).toBe(1600)
  })

  it('keeps the jump hidden during a click at the bottom and resumes streaming on release', () => {
    scroll.hold()
    expect(pinned).toBe(true)
    scroll.release()
    height += 50; scroll.changed(); advance()
    expect(top).toBe(1650)
  })
  it('reveals the jump only when content grows below a held selection', () => {
    scroll.hold()
    height += 80; scroll.changed(); advance()
    scroll.release()
    expect(pinned).toBe(false)
    expect(writes).toEqual([])
    height -= 80; scroll.changed(); advance()
    expect(pinned).toBe(true)
  })
  it('hides the jump at a fractional bottom and when the conversation fits', () => {
    scroll.input(-100); top = 1500; scroll.observe()
    expect(pinned).toBe(false)
    scroll.input(150); top = 1598.75; scroll.observe()
    expect(pinned).toBe(true)
    height = 300; top = 0; scroll.changed(); advance()
    scroll.input(-100)
    expect(pinned).toBe(true)
    height = 600; scroll.changed(); advance()
    expect(top).toBe(200)
  })
  it('detects native upward movement before wheel/scroll delivery, even during content growth', () => {
    scroll.changed() // A follow frame is already pending.
    top -= 0.5 // compositor moved, JS wheel/scroll events have not arrived
    height += 50
    scroll.changed() // ResizeObserver arrives first
    advance(100)
    expect(top).toBe(1599.5)
    expect(writes).toEqual([])
    expect(pinned).toBe(false)
  })
  it('releases before the first native frame and does not reattach on a stale bottom position', () => {
    scroll.input(-1)
    scroll.input(0.1) // tiny opposite event while native scroll still reports bottom
    scroll.observe()
    height += 80
    scroll.changed(); advance(80)
    expect(top).toBe(1600)
    expect(pinned).toBe(false)
    expect(writes).toEqual([])
  })
  it('stays released near bottom and resumes only after actual downward return', () => {
    scroll.input(-20); top = 1580; scroll.observe()
    scroll.input(1); top = 1581; scroll.observe()
    height += 20; scroll.changed(); advance()
    expect(top).toBe(1581)
    expect(pinned).toBe(false)
    scroll.input(60); top = 1620; scroll.observe()
    expect(pinned).toBe(true)
    height += 30; scroll.changed(); advance()
    expect(top).toBe(1650)
  })
  it('follows streaming and delayed images without a polling settle animation', () => {
    height += 40; scroll.changed(); scroll.changed(); advance()
    expect(writes).toEqual([1640])
    advance(300)
    height += 120; scroll.changed(); advance()
    expect(top).toBe(1760)
    expect(frames.size).toBe(0)
  })
  it('keeps the jump available when native scrolling takes over before reaching the end', () => {
    top = 500; scroll.observe(); scroll.jump(); advance(2)
    scroll.input(20); top += 20; scroll.observe()
    expect(pinned).toBe(false)
    top = 1600; scroll.observe()
    expect(pinned).toBe(true)
  })
  it('never scrolls backwards when the first frame predates a send in the same frame', () => {
    height += 80
    vi.mocked(performance.now).mockReturnValueOnce(22)
    scroll.jump()
    advance() // rAF timestamps the frame at 16 ms, before the send handler at 22 ms.
    expect(top).toBe(1600)
    advance()
    expect(top).toBeGreaterThan(1600)
    advance(16)
    expect(top).toBe(1680)
  })
  it('interrupts return-to-bottom animation on upward input and rejects already queued callbacks', () => {
    top = 800; scroll.observe(); scroll.jump()
    advance(3)
    const queued = [...frames.values()]
    scroll.input(-20); top -= 20
    const reading = top
    queued.forEach(callback => callback(now + 100))
    height += 100; scroll.changed(); advance(50)
    expect(top).toBe(reading)
    expect(pinned).toBe(false)
  })
  it('does not mistake a content-shrink clamp or elastic bottom overscroll for user navigation', () => {
    height -= 100; top = height - 400
    scroll.changed(); advance()
    expect(pinned).toBe(true)
    top += 20; scroll.observe(); top -= 20; scroll.observe()
    expect(pinned).toBe(true)
  })
  it('allows scrollbar drag back to bottom and explicit jumps, but touch hold blocks growth', () => {
    scroll.hold(); height += 100; scroll.changed(); advance()
    expect(writes).toEqual([])
    scroll.drag(); top = 1000; scroll.observe(); top = 1700; scroll.observe()
    expect(pinned).toBe(true)
    scroll.hold(); top = 800; scroll.observe(); scroll.jump(false)
    expect(top).toBe(1700)
    expect(pinned).toBe(true)
  })
  it('positions a longer conversation and a new stop notice before paint without duplicate writes', () => {
    scroll.reset()
    height = 4000
    scroll.syncLayout()
    expect(top).toBe(3600)
    height += 34
    scroll.changed()
    scroll.syncLayout()
    expect(top).toBe(3634)
    advance()
    expect(writes).toEqual([3600, 3634])
  })
  it('keeps the reader in place and leaves an explicit jump in control during layout', () => {
    top = 900
    height += 34
    scroll.syncLayout()
    expect(top).toBe(900)
    expect(pinned).toBe(false)
    scroll.jump()
    advance(2)
    const partial = top
    scroll.syncLayout()
    expect(top).toBe(partial)
    expect(top).toBeLessThan(1634)
    advance(20)
    expect(top).toBe(1634)
  })
  it('reset follows a new conversation and disposed work cannot change its position', () => {
    scroll.input(-20); top = 1580; scroll.observe()
    scroll.reset(); scroll.changed(); advance()
    expect(top).toBe(1600)
    height += 100; scroll.changed(); scroll.dispose(); advance()
    expect(top).toBe(1600)
  })
})
