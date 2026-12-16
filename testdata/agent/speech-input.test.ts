import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { evalBrowserViewMain } from '../../src/services/browser/eval'
import { handleSpeechInput } from '../../src/services/agent/tools/speechInput'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('../../src/services/browser/eval', () => ({ evalBrowserViewMain: vi.fn() }))

const arm = { action: 'arm' as const, origin: 'https://example.test', text: 'Hello', selector: '#record', language: 'en-US' }
const page = { origin: arm.origin, href: arm.origin + '/test', documentTime: 100, secure: true }
const clip = { directory: 'generated', clips: [{ file: '01.wav', duration_ms: 810 }] }

beforeEach(() => vi.resetAllMocks())
describe('网页合成输入宿主', () => {
  it('在本机合成前核对页面来源和文本', async () => {
    for (const bad of [{text:'{{secret:login}}'}, {text:'x'.repeat(301)}, {nth:0}, {language:'unsupported'}]) {
      expect(JSON.parse(await handleSpeechInput('tab', { ...arm, ...bad })).ok).toBe(false)
    }
    expect(evalBrowserViewMain).not.toHaveBeenCalled()
    vi.mocked(evalBrowserViewMain).mockResolvedValueOnce({ ...page, origin: 'https://other.test' })
    expect(JSON.parse(await handleSpeechInput('tab', arm)).ok).toBe(false)
    expect(invoke).not.toHaveBeenCalled()
  })
  it('只读取本次生成的片段，不把 WAV 或本地路径写进回执', async () => {
    vi.mocked(evalBrowserViewMain).mockResolvedValueOnce(page).mockResolvedValueOnce({ ok: true, synthetic: true, status: 'armed' })
    vi.mocked(invoke).mockResolvedValueOnce(clip).mockResolvedValueOnce('UklGRg==')
    expect(JSON.parse(await handleSpeechInput('tab', arm))).toEqual({ ok: true, synthetic: true, status: 'armed', duration_ms: 810 })
    expect(invoke).toHaveBeenLastCalledWith('read_file_bytes', {path: 'generated/01.wav'})
    expect(evalBrowserViewMain).toHaveBeenLastCalledWith('tab', expect.stringContaining('"documentTime":100'))
  })
  it('长句按同一文档分段传输，最后一段才准备输入', async () => {
    vi.mocked(evalBrowserViewMain).mockResolvedValueOnce(page).mockResolvedValueOnce({ok:true, received:360000})
      .mockResolvedValueOnce({ok:true, status:'armed'})
    vi.mocked(invoke).mockResolvedValueOnce(clip).mockResolvedValueOnce('A'.repeat(698000))
    const result = JSON.parse(await handleSpeechInput('tab', {...arm, text:'x'.repeat(153)}))
    expect(result.status).toBe('armed')
    const scripts = vi.mocked(evalBrowserViewMain).mock.calls.slice(1).map(call => call[1])
    expect(scripts).toHaveLength(2)
    expect(scripts.every(script => new TextEncoder().encode(script).length < 400000)).toBe(true)
    expect(scripts[0]).toContain('"action":"stage"')
    expect(scripts[1]).toContain('"offset":360000')
    expect(scripts[1]).toContain('"action":"arm"')
  })
  it('分段传输未获确认时清理缓存，不准备输入', async () => {
    vi.mocked(evalBrowserViewMain).mockResolvedValueOnce(page).mockResolvedValueOnce({ok:true, received:14}).mockResolvedValueOnce({ok:true})
    vi.mocked(invoke).mockResolvedValueOnce(clip).mockResolvedValueOnce('A'.repeat(360004))
    expect(JSON.parse(await handleSpeechInput('tab', arm)).ok).toBe(false)
    expect(evalBrowserViewMain).toHaveBeenLastCalledWith('tab', expect.stringContaining('"action":"discard"'))
  })
  it('合成中途停止时不接入页面', async () => {
    const controller = new AbortController()
    vi.mocked(evalBrowserViewMain).mockResolvedValueOnce(page)
    vi.mocked(invoke).mockImplementationOnce(async () => { controller.abort(); return clip })
    await expect(handleSpeechInput('tab', arm, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(evalBrowserViewMain).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledTimes(1)
  })
  it('取消与查询均不合成或读取文件', async () => {
    for (const action of ['status', 'cancel'] as const) {
      vi.mocked(evalBrowserViewMain).mockResolvedValueOnce({ok:true, status:'idle'})
      expect(JSON.parse(await handleSpeechInput('tab', {action,origin:arm.origin})).status).toBe('idle')
    }
    expect(invoke).not.toHaveBeenCalled()
  })
})
