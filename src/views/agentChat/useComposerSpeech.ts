import { Channel, invoke } from '@tauri-apps/api/core'
import { computed, ref } from 'vue'

type Phase = 'idle' | 'preparing' | 'starting' | 'recording' | 'transcribing'
type Recording = { id: string; requested: boolean }
type Progress = { received: number; total: number }
type SpeechEvent = 'recording' | 'transcribing' | { meter: { level: number; elapsed_ms: number } } | { preview: string }
const HOLD_MS = 350

export function useComposerSpeech(insertText: (text: string) => void) {
  const phase = ref<Phase>('idle')
  const error = ref('')
  const preview = ref('')
  const levels = ref<number[]>([])
  const elapsed = ref(0)
  const holding = ref(false)
  let press: { id: number; start: number; recording: Recording } | undefined
  let holdTimer: ReturnType<typeof setTimeout> | undefined
  const progress = ref<Progress | null>(null)
  const downloadProgress = computed(() => phase.value === 'preparing' ? progress.value : null)
  let preparation: Promise<void> | undefined
  let current: Recording | undefined

  const status = computed(() => {
    if (phase.value === 'starting') return '正在启用麦克风'
    if (phase.value === 'recording') return holding.value ? '松开结束' : '正在录音，点击停止'
    if (phase.value === 'transcribing') return '正在识别语音'
    return ''
  })

  function warn(reason: unknown) {
    error.value = typeof reason === 'string' ? reason : '语音输入暂时不可用，请重试'
  }

  function stop(recording: Recording, discard: boolean) {
    return invoke('speech_stop', { recordingId: recording.id, discard })
  }

  function resetPress() {
    clearTimeout(holdTimer)
    press = undefined
    holding.value = false
  }

  function resetFeedback() {
    resetPress()
    preview.value = ''
    levels.value = []
    elapsed.value = 0
  }

  function cancel() {
    resetFeedback()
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

  function start() {
    resetFeedback()
    const recording = { id: crypto.randomUUID(), requested: false }
    current = recording
    error.value = ''
    phase.value = 'preparing'
    void record(recording)
    return recording
  }

  async function record(recording: Recording) {
    try {
      await prepareModel()
      if (current !== recording) return
      const events = new Channel<SpeechEvent>()
      events.onmessage = state => {
        if (current !== recording) {
          if (state === 'recording') void stop(recording, true).catch(() => undefined)
          return
        }
        if (state === 'transcribing') phase.value = state
        else if (phase.value === 'transcribing') return
        else if (state === 'recording') phase.value = state
        else if ('preview' in state) preview.value = state.preview
        else {
          elapsed.value = Math.floor(state.meter.elapsed_ms / 1000)
          levels.value = [...levels.value.slice(-15), state.meter.level]
        }
      }
      phase.value = 'starting'
      recording.requested = true
      const text = await invoke<string | null>('speech_record', { recordingId: recording.id, phase: events })
      if (current === recording && text) insertText(text)
    } catch (reason) {
      if (current === recording) warn(reason)
    } finally {
      if (current === recording) {
        resetFeedback()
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

  // Begin on pointer down, not after the long-press threshold. A short first
  // tap keeps recording. Releasing a hold during setup must not start a late mic.
  function pressStart(id: number) {
    if (phase.value !== 'idle') return false
    const recording = start()
    press = { id, start: performance.now(), recording }
    holdTimer = setTimeout(() => { holding.value = true }, HOLD_MS)
    return true
  }

  function pressEnd(id: number, interrupted = false) {
    if (!press || press.id !== id || press.recording !== current) return
    const held = holding.value || performance.now() - press.start >= HOLD_MS
    resetPress()
    if (interrupted) cancel()
    else if (held && phase.value !== 'transcribing') toggle()
  }

  function interruptPress() {
    if (press) cancel()
  }

  return { phase, status, error, preview, levels, elapsed, downloadProgress, toggle, cancel, pressStart, pressEnd, interruptPress }
}
