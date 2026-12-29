// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { createApp, h, nextTick, ref } from 'vue'
import Composer from '../../src/views/agentChat/AgentChatComposer.vue'
import { useComposerSpeech } from '../../src/views/agentChat/useComposerSpeech'

vi.mock('../../src/services/agent/chat', () => ({ encodeFolderToken: () => '' }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ readText: vi.fn(), writeText: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage = (_event: unknown) => {}
  },
  invoke: vi.fn(),
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('Agent composer speech input', () => {
  const native = vi.mocked(invoke)

  beforeEach(() => { native.mockReset() })
  afterEach(() => { vi.useRealTimers() })

  function recordingFixture() {
    const transcript = deferred<string>()
    const insert = vi.fn()
    const speech = useComposerSpeech(insert)
    let send!: (event: unknown) => void
    native.mockImplementation((command, args) => {
      if (command === 'speech_record') {
        send = (args as { phase: { onmessage: typeof send } }).phase.onmessage
        send('recording')
        return transcript.promise as Promise<never>
      }
      return Promise.resolve(undefined as never)
    })
    return { speech, insert, transcript, send: (event: unknown) => send(event) }
  }

  it('keeps a tap recording, replaces previews and inserts only the final text', async () => {
    const { speech, insert, transcript, send } = recordingFixture()
    expect(speech.pressStart(5)).toBe(true)
    speech.pressEnd(5)
    await vi.waitFor(() => expect(speech.phase.value).toBe('recording'))
    expect(speech.pressStart(6)).toBe(false)
    send({ preview: '学习' })
    send({ preview: '学习通' })
    for (let i = 0; i < 20; i++) send({ meter: { level: i, elapsed_ms: 100 * i } })
    expect(speech.preview.value).toBe('学习通')
    expect(speech.levels.value).toHaveLength(16)
    expect(speech.levels.value[0]).toBe(4)
    expect(speech.elapsed.value).toBe(1)
    speech.toggle()
    send({ preview: '迟到的预览' })
    expect(speech.preview.value).toBe('学习通')
    expect(insert).not.toHaveBeenCalled()
    transcript.resolve('打开学习通。')
    await vi.waitFor(() => expect(insert).toHaveBeenCalledExactlyOnceWith('打开学习通。'))
    expect(speech.preview.value).toBe('')
    expect(speech.elapsed.value).toBe(0)
    expect(speech.levels.value).toEqual([])
  })

  it('ends a hold just once, even if pointer capture is lost immediately after release', async () => {
    vi.useFakeTimers()
    const { speech, transcript, insert } = recordingFixture()
    speech.pressStart(1)
    await vi.advanceTimersByTimeAsync(400)
    expect(speech.status.value).toBe('松开结束')
    speech.pressEnd(2)
    expect(speech.phase.value).toBe('recording')
    speech.pressEnd(1)
    speech.pressEnd(1, true)
    expect(native.mock.calls.filter(([name]) => name === 'speech_stop')).toEqual([
      ['speech_stop', expect.objectContaining({ discard: false })],
    ])
    transcript.resolve('保留末句')
    await vi.advanceTimersByTimeAsync(0)
    expect(insert).toHaveBeenCalledExactlyOnceWith('保留末句')
  })

  it('preserves the automatic final result when a long press reaches the time limit', async () => {
    vi.useFakeTimers()
    const { speech, send, insert, transcript } = recordingFixture()
    speech.pressStart(-1)
    await vi.advanceTimersByTimeAsync(60000)
    send('transcribing')
    speech.pressEnd(-1)
    transcript.resolve('完整录音')
    await vi.advanceTimersByTimeAsync(0)
    expect(insert).toHaveBeenCalledExactlyOnceWith('完整录音')
  })

  it('does not start a late microphone after a hold is released during setup', async () => {
    vi.useFakeTimers()
    const ready = deferred<undefined>()
    native.mockReturnValueOnce(ready.promise)
    const speech = useComposerSpeech(vi.fn())
    speech.pressStart(1)
    await vi.advanceTimersByTimeAsync(400)
    speech.pressEnd(1)
    ready.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(speech.phase.value).toBe('idle')
    expect(native).toHaveBeenCalledTimes(1)
  })

  it('discards audio and ignores late previews when a hold is interrupted', async () => {
    const { speech, send, insert, transcript } = recordingFixture()
    speech.pressStart(1)
    await vi.waitFor(() => expect(speech.phase.value).toBe('recording'))
    send({ preview: '旧预览' })
    speech.interruptPress()
    send({ preview: '旧对话' })
    transcript.resolve('取消的录音')
    await Promise.resolve()
    expect(speech.preview.value).toBe('')
    expect(speech.phase.value).toBe('idle')
    expect(insert).not.toHaveBeenCalled()
    expect(native).toHaveBeenLastCalledWith('speech_stop', expect.objectContaining({ discard: true }))
  })

  it('prepares the model and inserts the final text through the draft callback', async () => {
    const transcript = deferred<string>()
    native.mockImplementation((command, args) => {
      if (command === 'speech_record') {
        const { phase } = args as { phase: { onmessage: (phase: string) => void } }
        phase.onmessage('recording')
        return transcript.promise as Promise<never>
      }
      return Promise.resolve(undefined as never)
    })
    const insert = vi.fn()
    const speech = useComposerSpeech(insert)
    speech.toggle()
    await vi.waitFor(() => expect(speech.phase.value).toBe('recording'))
    expect(speech.downloadProgress.value).toBeNull()
    speech.toggle()
    expect(insert).not.toHaveBeenCalled()
    transcript.resolve('这是可编辑的草稿')
    await vi.waitFor(() => expect(insert).toHaveBeenCalledExactlyOnceWith('这是可编辑的草稿'))
    expect(native.mock.calls.map(([command]) => command)).toEqual(['speech_prepare', 'speech_record', 'speech_stop'])
    expect(native.mock.calls[2]?.[1]).toMatchObject({ discard: false })
    expect(speech.phase.value).toBe('idle')
  })

  it('previews in the mounted composer, waits for IME input and never submits', async () => {
    const { send, transcript } = recordingFixture()
    const draft = ref('')
    const submit = vi.fn()
    const root = document.createElement('div')
    document.body.append(root)
    const app = createApp({ render: () => h(Composer, {
      draft: draft.value, 'onUpdate:draft': (text: string) => { draft.value = text }, onSubmit: submit,
      active: true, threadPinned: true, composerFiles: [], composerImages: [], sending: false, canSubmit: true,
      agentHasVision: true, agentModelLabel: '模型', composerPlaceholder: '', fileManagerLabel: '',
      contextUsageLabel: '', contextUsagePercent: 1, contextRingDash: '', contextCompacting: false,
      contextUsageRows: [], contextTipNote: '',
    }) })
    app.mount(root)
    try {
      const input = root.querySelector<HTMLElement>('.composer-input')!
      const button = root.querySelector<HTMLButtonElement>('.composer-speech')!
      button.setPointerCapture = vi.fn()
      const tap = () => {
        for (const type of ['pointerdown', 'pointerup', 'lostpointercapture']) {
          button.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, isPrimary: true }))
        }
        button.dispatchEvent(new MouseEvent('click', { detail: 1 }))
      }
      tap()
      await vi.waitFor(() => expect(button.classList.contains('is-recording')).toBe(true))
      send({ preview: '语音预览' })
      await nextTick()
      expect(root.querySelector('.speech-preview')?.textContent).toBe('语音预览')
      expect(draft.value).toBe('')
      tap()
      expect(native).toHaveBeenLastCalledWith('speech_stop', expect.objectContaining({ discard: false }))
      input.dispatchEvent(new CompositionEvent('compositionstart'))
      input.textContent = '手动输入'
      transcript.resolve('语音文字。')
      await vi.waitFor(() => expect(root.querySelector('.speech-preview')).toBeNull())
      expect(input.textContent).toBe('手动输入')
      input.dispatchEvent(new CompositionEvent('compositionend'))
      await nextTick()
      expect(draft.value).toBe('手动输入\n语音文字。')
      const shortcut = () => input.dispatchEvent(new KeyboardEvent('keydown', {
        code: 'KeyM', ctrlKey: true, shiftKey: true, cancelable: true,
      }))
      const next = recordingFixture()
      input.dispatchEvent(new CompositionEvent('compositionstart'))
      expect(shortcut()).toBe(true)
      input.dispatchEvent(new CompositionEvent('compositionend'))
      expect(shortcut()).toBe(false)
      await vi.waitFor(() => expect(button.classList.contains('is-recording')).toBe(true))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      next.transcript.resolve('忽略已取消的结果')
      await nextTick()
      expect(native).toHaveBeenLastCalledWith('speech_stop', expect.objectContaining({ discard: true }))
      expect(draft.value).toBe('手动输入\n语音文字。')
      expect(submit).not.toHaveBeenCalled()
    } finally {
      app.unmount()
      root.remove()
    }
  })

  it('drops a transcript that arrives after leaving the current chat', async () => {
    const transcript = deferred<string>()
    native.mockImplementation(command => command === 'speech_record'
      ? transcript.promise as Promise<never>
      : Promise.resolve(undefined as never))
    const insert = vi.fn()
    const speech = useComposerSpeech(insert)
    speech.toggle()
    await vi.waitFor(() => expect(native).toHaveBeenCalledWith('speech_record', expect.anything()))
    speech.cancel()
    const request = native.mock.calls.find(([command]) => command === 'speech_record')?.[1] as {
      recordingId: string
      phase: { onmessage: (phase: string) => void }
    }
    request.phase.onmessage('recording')
    transcript.resolve('来自旧对话的录音')
    await Promise.resolve()
    expect(insert).not.toHaveBeenCalled()
    expect(native).toHaveBeenLastCalledWith('speech_stop', { recordingId: request.recordingId, discard: true })
    expect(speech.phase.value).toBe('idle')
  })

  it('does not open the microphone if the user leaves during model preparation', async () => {
    const ready = deferred<undefined>()
    native.mockReturnValueOnce(ready.promise)
    const speech = useComposerSpeech(vi.fn())
    speech.toggle()
    speech.cancel()
    ready.resolve(undefined)
    await Promise.resolve()
    expect(native.mock.calls.map(([command]) => command)).toEqual(['speech_prepare'])
  })

  it('shows the same download when the popup is reopened and leaves recording off in the background', async () => {
    const ready = deferred<undefined>()
    native.mockReturnValueOnce(ready.promise)
    const speech = useComposerSpeech(vi.fn())
    speech.toggle()
    const { progress } = native.mock.calls[0]?.[1] as {
      progress: { onmessage: (value: { received: number; total: number }) => void }
    }
    expect(speech.downloadProgress.value).toBeNull()
    progress.onmessage({ received: 10, total: 100 })
    expect(speech.downloadProgress.value).toEqual({ received: 10, total: 100 })
    expect(speech.status.value).toBe('')

    speech.cancel()
    expect(speech.downloadProgress.value).toBeNull()
    progress.onmessage({ received: 55, total: 100 })
    speech.toggle()
    expect(speech.downloadProgress.value).toEqual({ received: 55, total: 100 })
    expect(native).toHaveBeenCalledTimes(1)

    speech.cancel()
    ready.resolve(undefined)
    await Promise.resolve()
    await Promise.resolve()
    expect(native.mock.calls.map(([command]) => command)).toEqual(['speech_prepare'])
    expect(speech.phase.value).toBe('idle')
  })
})
