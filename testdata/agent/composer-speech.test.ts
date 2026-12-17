import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { useComposerSpeech } from '../../src/views/agentChat/useComposerSpeech'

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
