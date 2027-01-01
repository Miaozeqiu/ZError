// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { prefersReducedMotion, useInterfaceMotion, type MotionMode } from '../../src/services/ui/motion'

const mount = (initial: MotionMode, reduced: boolean) => {
  const mode = ref(initial)
  const media = Object.assign(new EventTarget(), { matches: reduced })
  const matchMedia = vi.fn(() => media)
  vi.stubGlobal('matchMedia', matchMedia)
  const scope = effectScope()
  scope.run(() => useInterfaceMotion(() => mode.value))
  const change = (matches: boolean) => {
    media.matches = matches
    media.dispatchEvent(new Event('change'))
  }
  return { mode, change, matchMedia, scope }
}

afterEach(() => {
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.motion
})

it('explicit modes control CSS and scripted motion without changing the system query', () => {
  const { mode, change, matchMedia, scope } = mount('on', true)
  expect(document.documentElement.dataset.motion).toBe('on')
  expect(prefersReducedMotion()).toBe(false)
  mode.value = 'reduced'
  change(false)
  expect(document.documentElement.dataset.motion).toBe('reduced')
  expect(prefersReducedMotion()).toBe(true)
  expect(matchMedia).not.toHaveBeenCalled()
  scope.stop()
})

it('only follows live OS changes while selected, including after a second switch', () => {
  const { mode, change, matchMedia, scope } = mount('system', true)
  expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
  expect(prefersReducedMotion()).toBe(true)
  change(false)
  expect(prefersReducedMotion()).toBe(false)
  mode.value = 'on'
  change(true)
  expect(prefersReducedMotion()).toBe(false)
  mode.value = 'system'
  expect(prefersReducedMotion()).toBe(true)
  scope.stop()
  change(false)
  expect(document.documentElement.dataset.motion).toBeUndefined()
})
