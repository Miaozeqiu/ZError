// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import script from '../../src/services/browser/speechInput.js?raw'

const run = new Function('request', 'return ' + script.trim() + '(request)') as (request: object) => any
const request = (action = 'arm', overrides = {}) => run({
  action, selector: '#mic', origin: location.origin, href: location.href, documentTime: performance.timeOrigin, wav: 'YQ==', ...overrides,
})
const real = vi.fn()
const stop = vi.fn()
const close = vi.fn(async () => {})
const stream = { getTracks: () => [{ stop }] }
const source = { connect: vi.fn(), start: vi.fn(), disconnect: vi.fn(), onended: null as (() => void) | null }
class Audio {
  state = 'running'
  currentTime = 0
  resume = async () => {}
  decodeAudioData = async () => ({ duration: 1 })
  createBufferSource = () => source
  createMediaStreamDestination = () => ({ stream })
  close = close
}
let button: HTMLButtonElement
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('AudioContext', Audio)
  Object.defineProperty(navigator, 'mediaDevices', { value: Object.create({ getUserMedia: real }), configurable: true })
  document.body.innerHTML = '<button id="mic">Record</button><button>Other</button>'
  button = document.querySelector('button')!
  vi.spyOn(button, 'getClientRects').mockReturnValue([{}] as DOMRectList)
})
afterEach(() => {
  request('cancel')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
describe('一次性网页合成输入', () => {
  it('只响应指定按钮，音频结束后恢复继承的设备方法并释放资源', async () => {
    expect(request().status).toBe('armed')
    expect(request().ok).toBe(false)
    document.querySelectorAll('button')[1].click()
    expect(navigator.mediaDevices.getUserMedia).toBe(real)
    button.click()
    expect(await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } })).toBe(stream)
    expect(request('status').status).toBe('playing')
    expect(source.start).toHaveBeenCalledWith(0.25)
    await expect(navigator.mediaDevices.getUserMedia({ audio: true })).rejects.toMatchObject({name:'NotAllowedError'})
    expect(request('status').status).toBe('playing')
    source.onended!()
    vi.advanceTimersByTime(260)
    expect(request('status').status).toBe('ended')
    expect(stop).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(Object.hasOwn(navigator.mediaDevices, 'getUserMedia')).toBe(false)
    expect(real).not.toHaveBeenCalled()
    expect(document.querySelector('[role=status]')).toBeNull()
  })
  it('只接受同一文档中连续的片段，过期或被取消时清理', () => {
    const first = {transfer:'a', offset:0, wav:'YQ'}
    const last = {transfer:'a', offset:2, wav:'=='}
    expect(request('stage', first).received).toBe(2)
    expect(request('arm', {...last, transfer:'b'}).ok).toBe(false)
    expect(request('arm', {...last, offset:3}).ok).toBe(false)
    expect(request('arm', {...last, documentTime:-1}).ok).toBe(false)
    expect(request('status').status).not.toBe('armed')
    vi.advanceTimersByTime(16000)
    expect(request('arm', last).ok).toBe(false)
    expect(request('stage', first).received).toBe(2)
    request('cancel')
    expect(request('arm', last).ok).toBe(false)
    expect(request('stage', first).received).toBe(2)
    expect(request('arm', last).status).toBe('armed')
    expect(window[Symbol.for('zerror.speechBuffer') as any]).toBeUndefined()
  })
  it('拒绝错站、已刷新、非唯一或禁用按钮', () => {
    for (const bad of [{ origin: 'https://other.invalid' }, { href: location.href+'#new' }, { documentTime: -1 }, { selector: 'button' }, {selector:'['}])
      expect(request('arm', bad).ok).toBe(false)
    button.disabled = true
    expect(request().ok).toBe(false)
    expect(navigator.mediaDevices.getUserMedia).toBe(real)
  })
  it('按序号定位，按钮重排后不触发录音', () => {
    expect(request('arm', { selector: 'button', nth: 3 }).ok).toBe(false)
    expect(request('arm', { selector: 'button', nth: 1 }).status).toBe('armed')
    document.body.prepend(document.createElement('button'))
    const listener = vi.fn()
    button.addEventListener('click', listener)
    button.click()
    expect(listener).not.toHaveBeenCalled()
    expect(navigator.mediaDevices.getUserMedia).toBe(real)
    expect(request('status').status).toBe('expired')
  })
  it('未点击、无请求、导航和取消都会清理', () => {
    request()
    vi.advanceTimersByTime(31000)
    expect(request('status').status).toBe('expired')
    request()
    button.click()
    vi.advanceTimersByTime(4100)
    expect(request('status').status).toBe('expired')
    for (const event of ['pagehide', 'hashchange', 'popstate', 'cancel']) {
      request()
      button.click()
      if (event === 'cancel') request('cancel')
      else window.dispatchEvent(new Event(event))
      expect(request('status').status).toBe('cancelled')
      expect(navigator.mediaDevices.getUserMedia).toBe(real)
    }
  })
  it('拒绝摄像头请求，不回退到硬件', async () => {
    request()
    button.click()
    await expect(navigator.mediaDevices.getUserMedia({ audio: true, video: true })).rejects.toMatchObject({name:'NotAllowedError'})
    expect(real).not.toHaveBeenCalled()
    expect(navigator.mediaDevices.getUserMedia).toBe(real)
  })
  it('解码期间取消不会启动播放', async () => {
    request()
    button.click()
    const pending = navigator.mediaDevices.getUserMedia({ audio: true })
    request('cancel')
    await expect(pending).rejects.toMatchObject({name:'NotReadableError'})
    expect(source.start).not.toHaveBeenCalled()
    expect(navigator.mediaDevices.getUserMedia).toBe(real)
  })
})
