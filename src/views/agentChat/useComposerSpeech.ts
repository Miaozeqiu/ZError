import { Channel, invoke } from '@tauri-apps/api/core'
import { computed, ref } from 'vue'

type Phase = 'idle' | 'preparing' | 'starting' | 'recording' | 'transcribing'
type Recording = { id: string; requested: boolean }
type Progress = { received: number; total: number }

export function useComposerSpeech(insertText: (text: string) => void) {
  const phase = ref<Phase>('idle')
  const error = ref('')
  const progress = ref<Progress | null>(null)
  const downloadProgress = computed(() => phase.value === 'preparing' ? progress.value : null)
  let preparation: Promise<void> | undefined
  let current: Recording | undefined

  const status = computed(() => {
    if (phase.value === 'starting') return '正在启用麦克风'
    if (phase.value === 'recording') return '正在录音，点击停止'
    if (phase.value === 'transcribing') return '正在识别语音'
    return ''
  })

  function warn(reason: unknown) {
    error.value = typeof reason === 'string' ? reason : '语音输入暂时不可用，请重试'
  }

  function stop(recording: Recording, discard: boolean) {
    return invoke('speech_stop', { recordingId: recording.id, discard })
  }

  function cancel() {
    const recording = current
    current = undefined
    phase.value = 'idle'
    error.value = ''
    if (recording?.requested) void stop(recording, true).catch(() => undefined)
  }

  function prepareModel() {
    if (preparation) return preparation
    let acceptingProgress = true
    const events = new Channel<Progress>()
    events.onmessage = value => {
      if (acceptingProgress && value.total > 0) progress.value = value
    }
    preparation = invoke<void>('speech_prepare', { progress: events }).finally(() => {
      acceptingProgress = false
      preparation = undefined
      progress.value = null
    })
    return preparation
  }

  async function start() {
    const recording = { id: crypto.randomUUID(), requested: false }
    current = recording
    error.value = ''
    phase.value = 'preparing'

    try {
      await prepareModel()
      if (current !== recording) return
      const events = new Channel<'recording' | 'transcribing'>()
      events.onmessage = state => {
        if (current === recording) phase.value = state
        else if (state === 'recording') void stop(recording, true).catch(() => undefined)
      }
      phase.value = 'starting'
      recording.requested = true
      const text = await invoke<string | null>('speech_record', { recordingId: recording.id, phase: events })
      if (current === recording && text) insertText(text)
    } catch (reason) {
      if (current === recording) warn(reason)
    } finally {
      if (current === recording) {
        phase.value = 'idle'
        current = undefined
      }
    }
  }

  function toggle() {
    if (phase.value === 'idle') return void start()
    if (phase.value === 'recording' && current) {
      const recording = current
      phase.value = 'transcribing'
      void stop(recording, false).catch(reason => {
        if (current !== recording) return
        cancel()
        warn(reason)
      })
      return
    }
    cancel()
  }

  return { phase, status, error, downloadProgress, toggle, cancel }
}
