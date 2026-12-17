(function (request) {
  // Runs in the selected top document. Keep the audio and MediaStream out of tool receipts.
  const key = Symbol.for('zerror.speechInput')
  const old = window[key]
  const { action, origin, href, documentTime, selector } = request
  let wav = request.wav
  const reject = error => ({ ok: false, reason: 'invalid', error })
  if (location.origin !== origin || !isSecureContext || window.top !== window)
    return reject('需要匹配当前安全页面的来源')
  const buffer = Symbol.for('zerror.speechBuffer')
  const staged = window[buffer]
  if (action === 'cancel') { old?.cancel(); staged?.clear() }
  if (action === 'discard') {
    if (staged && staged.id === request.transfer) staged.clear()
    return { ok: true }
  }
  if (action !== 'arm' && action !== 'stage') return old?.read() ?? { ok: true, status: 'idle' }
  if (location.href !== href || performance.timeOrigin !== documentTime)
    return reject('页面已变化，请重新定位录音按钮')
  if (old?.busy()) return reject('已有待用或正在使用的合成音频，请先取消')
  if (request.transfer) {
    if (request.offset === 0 && action === 'stage' && !staged) {
      const clear = () => {
        clearTimeout(timer)
        window.removeEventListener('pagehide', clear)
        if (window[buffer]?.clear === clear) delete window[buffer]
      }
      const timer = setTimeout(clear, 15000)
      window.addEventListener('pagehide', clear)
      window[buffer] = { id: request.transfer, data: '', clear }
    }
    const batch = window[buffer]
    if (!batch || batch.id !== request.transfer || batch.data.length !== request.offset || request.offset + wav.length > 2160000)
      return reject('合成音频片段不匹配')
    batch.data += wav
    if (action === 'stage') return { ok: true, received: batch.data.length }
    wav = batch.data
    batch.clear()
  } else if (action === 'stage') return reject('缺少音频传输标识')
  const devices = navigator.mediaDevices
  if (!devices?.getUserMedia || !window.AudioContext) return reject('当前网页不支持音频输入')
  let targets
  try { targets = document.querySelectorAll(selector) } catch { return reject('录音按钮选择器无效') }
  const index = request.nth === undefined && targets.length === 1 ? 0 : request.nth - 1
  const button = targets[index]
  if (!button || !button.getClientRects().length || getComputedStyle(button).visibility !== 'visible' || button.matches(':disabled,[aria-disabled=true]'))
    return reject('请定位一个可见、可用的录音按钮')

  const badge = document.createElement('div')
  badge.setAttribute('role', 'status')
  badge.style.cssText = 'position:fixed;top:10px;right:10px;z-index:2147483647;padding:6px 10px;border-radius:6px;background:#18304b;color:white;font:14px sans-serif;pointer-events:none'
  let original
  const deadline = Date.now() + 30000
  let state = 'armed', timer, audio, stream, source, expires = deadline
  const busy = () => ['armed', 'waiting', 'decoding', 'playing'].includes(state)
  const read = () => ({ ok: true, synthetic: true, status: state })
  const samePage = () => location.href === href && button.isConnected && document.querySelectorAll(selector)[index] === button
  function restore() {
    if (devices.getUserMedia !== provide) return
    if (original) Object.defineProperty(devices, 'getUserMedia', original)
    else delete devices.getUserMedia
  }
  function finish(status) {
    if (!busy()) return
    state = status
    clearTimeout(timer)
    window.removeEventListener('click', onClick, true)
    window.removeEventListener('pagehide', leave)
    window.removeEventListener('hashchange', leave)
    window.removeEventListener('popstate', leave)
    restore()
    badge.remove()
    source?.disconnect()
    stream?.getTracks().forEach(track => track.stop())
    audio?.close().catch(() => {})
    source = stream = audio = wav = null
    // Drop the closures holding the WAV, keeping only the last compact receipt.
    window[key] = { read: () => ({ ok: true, synthetic: true, status }), busy: () => false, cancel() {} }
  }
  function leave() { finish('cancelled') }
  function timeout(ms) {
    clearTimeout(timer)
    expires = Date.now() + ms
    timer = setTimeout(() => finish('expired'), ms)
  }
  async function provide(constraints) {
    if (state !== 'waiting') throw new DOMException('合成输入已使用', 'NotAllowedError')
    if (Date.now() >= expires || location.href !== href || !constraints?.audio || constraints.video) {
      finish('mismatch')
      throw new DOMException('合成输入仅接受一次纯音频请求', 'NotAllowedError')
    }
    state = 'decoding'
    try {
      audio = new AudioContext()
      const resumed = audio.resume()
      const bytes = Uint8Array.from(atob(wav), c => c.charCodeAt(0))
      wav = null
      const [clip] = await Promise.all([audio.decodeAudioData(bytes.buffer), resumed])
      if (state !== 'decoding' || location.href !== href || audio.state !== 'running') throw new Error()
      const output = audio.createMediaStreamDestination()
      stream = output.stream
      source = audio.createBufferSource()
      source.buffer = clip
      source.connect(output)
      source.onended = () => {
        if (state !== 'playing') return
        clearTimeout(timer)
        timer = setTimeout(() => finish('ended'), 250)
      }
      state = 'playing'
      badge.textContent = '正在输入合成语音'
      timeout(Math.ceil(clip.duration * 1000) + 3000)
      source.start(audio.currentTime + 0.25)
      return stream
    } catch {
      finish('failed')
      throw new DOMException('合成语音启动失败', 'NotReadableError')
    }
  }
  function onClick(event) {
    if (!event.composedPath().includes(button)) return
    window.removeEventListener('click', onClick, true)
    if (!samePage() || Date.now() >= deadline) {
      event.preventDefault()
      event.stopImmediatePropagation()
      finish('expired')
      return
    }
    try {
      original = Object.getOwnPropertyDescriptor(devices, 'getUserMedia')
      Object.defineProperty(devices, 'getUserMedia', { value: provide, configurable: true, writable: true })
      state = 'waiting'
      timeout(4000)
    } catch {
      event.preventDefault()
      event.stopImmediatePropagation()
      finish('failed')
    }
  }
  window[key] = { read, busy, cancel: leave }
  badge.textContent = '合成语音已就绪 · 仅本次录音'
  document.body.append(badge)
  window.addEventListener('click', onClick, true)
  window.addEventListener('pagehide', leave)
  window.addEventListener('hashchange', leave)
  window.addEventListener('popstate', leave)
  timeout(30000)
  return read()
})
