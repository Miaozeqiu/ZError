// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import { contextSummaryPrompt, estimateAgentContext } from '../../src/services/agent/context'
import { buildModelHistory } from '../../src/services/agent/modelHistory'
import type { AgentChatMessage, AgentChatSession } from '../../src/services/agent/chatTypes'
import { compactAgentRequestMessages } from '../../src/services/model/agentRequestContext'
import { estimateContextTokens, IMAGE_CONTEXT_TOKENS, resolveContextBudget } from '../../src/services/model/contextBudget'
import Composer from '../../src/views/agentChat/AgentChatComposer.vue'

const model = vi.hoisted(() => ({ id: 'model', hasVision: true }))
vi.mock('../../src/services/model/config', () => ({ modelConfigManager: { getSelectedAgentModel: () => model } }))
vi.mock('../../src/services/agent/prompts', () => ({ buildAgentSystemPrompt: () => '提示', browserWorkflowInstructions: '' }))
vi.mock('../../src/services/agent/agentSkills', () => ({ getEnabledSkillCatalog: () => [] }))
vi.mock('../../src/services/agent/agentProfiles', () => ({ getActiveAgentProfile: () => ({}) }))
vi.mock('../../src/services/agent/toolDiscovery', () => ({ modelAgentTools: () => [{ name: 'search_questions' }] }))
vi.mock('../../src/services/agent/tools', () => ({ availableAgentTools: () => [], assembleAgentTools: () => [] }))
vi.mock('../../src/services/app/settings', () => ({ useSettings: () => ({ settings: {} }) }))
vi.mock('../../src/services/browser/appBrowser', () => ({ peekAppBrowserUrl: () => '' }))
vi.mock('../../src/services/agent/chat', () => ({ encodeFolderToken: () => '' }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ readText: vi.fn(), writeText: vi.fn() }))

const picture = (id: string, n = 1): AgentChatMessage => ({
  id, role: 'user', content: '看图' + id, status: 'done', steps: [],
  attachments: Array.from({ length: n }, (_, i) => ({
    kind: 'image', filePath: 'image:' + id + i, fileName: id + i + '.png', imageUrl: 'data:image/png;base64,' + id + i,
  })),
})
const session = (...messages: AgentChatMessage[]): AgentChatSession => ({
  id: 'chat', title: '测试', messages, createdAt: 1, updatedAt: 1,
})
beforeEach(() => { model.hasVision = true })

describe('下一轮上下文明细', () => {
  it('空会话不虚增历史，预留随草稿调整，并计入文件元数据和图片尺寸', () => {
    const chat = session()
    const empty = estimateAgentContext(chat)
    expect(empty.history).toBe(0)
    expect(empty.draft).toBe(0)
    expect(empty.lastInput).toBeUndefined()
    const simple = estimateAgentContext(chat, '打开题库')
    const detailed = estimateAgentContext(chat, '详细分析')
    expect(simple.outputReserve).toBe(8192)
    expect(detailed.outputReserve).toBe(16384)
    expect(simple.limit - detailed.limit).toBe(detailed.outputReserve - simple.outputReserve)
    const files = [{ kind: 'file' as const, fileName: '题库.pdf', filePath: '/tmp/test.pdf' }]
    const img = { ...picture('one').attachments![0], imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' }
    const withFiles = estimateAgentContext(chat, '打开题库', [...files, img])
    expect(withFiles.draft).toBeGreaterThan(simple.draft)
    expect(withFiles.pendingImages).toBe(384)
    expect(estimateAgentContext(session({ ...picture('one'), attachments: [img] })).historyImages).toBe(384)
  })

  it('用同模型上次输入校准估算，实时状态单列，切换模型不复用', () => {
    const sample = { modelId: model.id, actual: 3900, estimated: 3200, live: 200 }
    const chat = session({ id: 'a', role: 'assistant', content: '完成', steps: [], status: 'done', contextSample: sample })
    const usage = estimateAgentContext(chat)
    expect(usage.live).toBe(200)
    expect(usage.lastInput).toBe(3900)
    expect(usage.adjustment).toBeGreaterThan(0)
    expect(usage.used).toBe(usage.system + usage.tools + usage.live + usage.history + usage.adjustment)
    sample.modelId = 'another'
    expect(estimateAgentContext(chat)).toMatchObject({ lastInput: undefined, adjustment: 0, live: 0 })
  })

  it('前文摘要保留可查证的任务结果，不在提示词中附加归档统计', () => {
    const text = '已删除「测试文件夹」，等待核对题目数量。'
    const prompt = contextSummaryPrompt({ text, coveredCount: 12, coveredThrough: 'last', updatedAt: 1, tokens: 20 })
    expect(prompt).toContain(text)
    expect(prompt).toContain('read_conversation_history')
    expect(prompt).not.toContain('条消息已归档')
  })

  it('工具回执从回放中单独列出，与调用参数、历史图、新图均不重复计入', () => {
    const chat = session(picture('one'), {
      id: 'answer', role: 'assistant', content: '测试结果', status: 'done', steps: [],
      transcript: [
        { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'search_questions', arguments: '{"query":"测试"}' } }] },
        { role: 'tool', name: 'search_questions', tool_call_id: 'a', content: JSON.stringify({ text: '结果'.repeat(100) }) },
        { role: 'assistant', content: '测试结果' },
      ],
    })
    const u = estimateAgentContext(chat, '新消息', 2)
    const replay = compactAgentRequestMessages(buildModelHistory(chat.messages), new Set(), resolveContextBudget(undefined, 8192).target, true)
    expect(u.toolResults).toBeGreaterThan(180)
    expect(u.historyImages).toBe(IMAGE_CONTEXT_TOKENS)
    expect(u.pendingImages).toBe(2 * IMAGE_CONTEXT_TOKENS)
    expect(u.history + u.toolResults + u.historyImages).toBe(estimateContextTokens(replay))
    expect(u.used).toBe(u.system + u.tools + u.summary + u.study + u.history + u.toolResults + u.draft + u.images)
    expect(u.limit).toBe(resolveContextBudget(undefined, 8192).inputLimit)
    expect(u.outputReserve).toBe(resolveContextBudget(undefined, 8192).outputReserve)
  })

  it('历史图片沿用整组预算，已归档消息不再计入；手动跳过只影响本会话', () => {
    const chat = session(picture('archived'), picture('pair', 2), picture('latest', 2))
    chat.contextSummary = { text: '已归档', coveredThrough: 'archived', coveredCount: 1, updatedAt: 2, tokens: 3 }
    const before = estimateAgentContext(chat, '', 1)
    expect(before.historyImageCount).toBe(4)
    expect(before.historyImages).toBe(2 * IMAGE_CONTEXT_TOKENS)
    const other = { ...chat, id: 'other' }
    chat.skipHistoryImages = true
    const skipped = estimateAgentContext(chat, '', 1)
    expect(skipped.historyImages).toBe(0)
    expect(skipped.pendingImages).toBe(IMAGE_CONTEXT_TOKENS)
    expect(skipped.used).toBeLessThan(before.used)
    expect(estimateAgentContext(other, '', 1)).toEqual(before)
    chat.skipHistoryImages = false
    expect(estimateAgentContext(chat, '', 1)).toEqual(before)
    expect(chat.messages[2].attachments?.[1].imageUrl).toContain('latest1')
  })

  it('切换到非视觉模型自动跳过历史图，保留文字引用和原图，恢复视觉能力后重新按预算估算', () => {
    const chat = session(picture('image'))
    model.hasVision = false
    const plain = estimateAgentContext(chat)
    expect(plain.historyImages).toBe(0)
    expect(plain.historyImageCount).toBe(1)
    expect(plain.history).toBeGreaterThan(10)
    expect(plain.toolResults).toBe(0)
    model.hasVision = true
    expect(estimateAgentContext(chat).images).toBe(IMAGE_CONTEXT_TOKENS)
  })
})

describe('上下文圆环的历史图片开关', () => {
  let app: App, root: HTMLDivElement
  const mount = () => {
    const props = reactive({ showHistoryOption: true, skipHistoryImages: false })
    root = document.createElement('div')
    document.body.append(root)
    app = createApp({ render: () => h(Composer, {
      draft: '', threadPinned: true, composerFiles: [], composerImages: [], sending: false, canSubmit: true,
      agentHasVision: true, agentModelLabel: '模型', composerPlaceholder: '', fileManagerLabel: '',
      contextUsageLabel: '5k / 54k', lastInputLabel: '4.5k', contextUsagePercent: 1, contextRingDash: '', contextCompacting: false,
      contextUsageRows: [{ label: '历史图片', value: props.skipHistoryImages ? '0' : '4k' }], contextTipNote: '按 64k 窗口估算',
      ...props, onSkipHistoryImages: (skip: boolean) => { props.skipHistoryImages = skip },
    }) })
    app.mount(root)
    return props
  }
  afterEach(() => { app.unmount(); root.remove() })

  it('鼠标可移入浮层修改选项，明细立即更新，隐藏设置时恢复普通提示', async () => {
    const props = mount()
    const meter = root.querySelector<HTMLElement>('.context-meter')!
    meter.dispatchEvent(new MouseEvent('pointerenter'))
    await nextTick()
    expect(document.querySelector('.context-meter-tip-head')?.textContent).toContain('下次预估5k / 54k')
    expect(document.querySelector('.context-meter-tip-note')?.textContent).toContain('上次实际输入4.5k')
    const option = document.querySelector<HTMLInputElement>('.history-image-option input')!
    meter.dispatchEvent(new MouseEvent('pointerleave', { relatedTarget: option }))
    await nextTick()
    expect(option.isConnected).toBe(true)
    option.click()
    await nextTick()
    expect(props.skipHistoryImages).toBe(true)
    expect(document.querySelector('.context-meter-tip-row')?.textContent).toBe('历史图片0')
    props.showHistoryOption = false
    await nextTick()
    expect(document.querySelector('.history-image-option')).toBeNull()
    expect(document.querySelector('.context-meter-tip')?.getAttribute('role')).toBe('tooltip')
  })

  it('键盘从圆环进入复选框后，Escape 返回圆环', async () => {
    mount()
    const meter = root.querySelector<HTMLElement>('.context-meter')!
    meter.focus()
    await nextTick()
    meter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    await nextTick()
    const option = document.querySelector<HTMLInputElement>('.history-image-option input')!
    expect(document.activeElement).toBe(option)
    option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(document.activeElement).toBe(meter)
  })
})
