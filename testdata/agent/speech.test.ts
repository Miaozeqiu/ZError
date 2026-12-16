import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { synthesizeSpeech } from '../../src/services/agent/toolHandlers/speech'
import { SYNTHESIZE_SPEECH_TOOL } from '../../src/services/agent/toolDefs/speechTools'
import { validateToolCall } from '../../src/services/agent/core/tools'
import type { ChatToolContext } from '../../src/services/agent/toolContext'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const call = { id: 'tts', name: 'synthesize_speech', arguments: '{}' }
const run = (texts: string[], play?: boolean) => synthesizeSpeech({
  call, args: { texts, language: 'en-US', play }, ctx: { abort: new AbortController().signal } as ChatToolContext,
})

describe('本地语音合成', () => {
  it('按顺序批量合成，默认静音，回执不带原文或音频数据', async () => {
    const texts = ['Classic of Tea', 'tea ceremony']
    const receipt = { synthetic: true, clips: [{ file: '01.wav' }, { file: '02.wav' }] }
    vi.mocked(invoke).mockResolvedValueOnce(receipt)
    expect(JSON.parse(await run(texts))).toEqual(receipt)
    expect(invoke).toHaveBeenCalledWith('speech_synthesize', { texts, language: 'en-US', rate: 0, play: false })
  })
  it('拒绝空段、凭据、超长试听和路径参数', async () => {
    vi.mocked(invoke).mockClear()
    for (const texts of [[], [' '], ['{{secret:test}}'], ['bad\0input'], ['a'.repeat(241)]]) {
      expect(JSON.parse(await run(texts, true)).ok).toBe(false)
    }
    expect(invoke).not.toHaveBeenCalled()
    const invalid = { texts: ['tea'], language: 'en-US', path: 'custom.wav' }
    expect(validateToolCall([SYNTHESIZE_SPEECH_TOOL], { ...call, arguments: JSON.stringify(invalid) })).toBeTruthy()
  })
})
