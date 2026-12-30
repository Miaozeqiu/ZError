// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import Composer from '../../src/views/agentChat/AgentChatComposer.vue'
import { encodeFolderToken } from '../../src/services/agent/folderTokens'
import type { AgentChatQuote } from '../../src/services/agent/chatTypes'

vi.mock('../../src/services/agent/chat', async () => import('../../src/services/agent/folderTokens'))
vi.mock('../../src/views/agentChat/useAgentChatPanes', () => ({ quizCardForReview: () => true, openQuizReview: vi.fn() }))

let app: App
let root: HTMLDivElement
afterEach(() => {
  app.unmount()
  root.remove()
})

it('文字和选项共用同一排卡片，查看和逐条删除引用都不改变草稿或文件夹标签', async () => {
  const draft = ref('')
  const quotes = ref<AgentChatQuote[]>([])
  const option = { messageId: 'q', stepId: 's', uid: '1', key: 'D', text: '选项内容', question: '题干' }
  const submit = vi.fn()
  root = document.createElement('div')
  document.body.append(root)
  app = createApp({ render: () => h(Composer, {
    active: true, threadPinned: true, composerFiles: [], composerImages: [], sending: false, canSubmit: true,
    agentHasVision: true, agentModelLabel: '模型', composerPlaceholder: '', fileManagerLabel: '',
    contextUsageLabel: '', contextUsagePercent: 0, contextRingDash: '', contextCompacting: false,
    contextUsageRows: [], contextTipNote: '', draft: draft.value, quotes: quotes.value,
    'onUpdate:draft': (text: string) => { draft.value = text },
    onRemoveQuote: (index: number) => quotes.value.splice(index, 1),
    onSubmit: submit,
  }) })
  app.mount(root)
  const editor = root.querySelector<HTMLElement>('.composer-input')!
  const folder = document.createElement('span')
  folder.className = 'folder-mention'
  folder.dataset.folderId = '8'
  folder.dataset.folderName = '笔记'
  editor.append('把这段话整理到', folder)
  editor.dispatchEvent(new Event('input'))
  quotes.value.push('原文第一行\n\n第二行', option, '另一段')
  await nextTick()
  expect(root.querySelectorAll('.composer-attachments > .quote-card.is-compact')).toHaveLength(3)
  expect(Array.from(root.querySelectorAll('.quote-card-label'), el => el.textContent)).toEqual(['文字引用', '选项 D', '文字引用'])
  expect(root.querySelectorAll('.quote-card .attachment-corner-remove')).toHaveLength(3)
  root.querySelector<HTMLButtonElement>('[aria-label="查看引用原文"]')!.click()
  await nextTick()
  expect(document.querySelector('.quote-preview blockquote')?.textContent).toBe('原文第一行\n\n第二行')
  const remove = () => root.querySelector<HTMLButtonElement>('[aria-label="移除文字引用"]')!.click()
  remove()
  await nextTick()
  expect(document.querySelector('.quote-preview')).toBeNull()
  expect(Array.from(root.querySelectorAll('.quote-card-content'), el => el.textContent)).toEqual(['选项内容', '另一段'])
  remove()
  await nextTick()
  expect(root.querySelector('.quote-card-label')?.textContent).toBe('选项 D')
  root.querySelector<HTMLButtonElement>('[aria-label="移除选项 D 的引用"]')!.click()
  await nextTick()
  expect(root.querySelector('.composer-attachments')).toBeNull()
  expect(editor.querySelector('.folder-mention')).toBe(folder)
  expect(draft.value).toBe('把这段话整理到' + encodeFolderToken({ folderId: 8, folderName: '笔记' }))
  expect(submit).not.toHaveBeenCalled()
})
