import { describe, expect, it } from 'vitest'
import { cliToolTitle, localChatTitle, parseChatTitle, restoreChatTitle, titleTopic } from '../../src/services/agent/chatTitle'
import type { AgentChatMessage, AgentChatSession } from '../../src/services/agent/chatTypes'
import { encodeFolderToken } from '../../src/services/agent/folderTokens'

const user = (content: string, extra: Partial<AgentChatMessage> = {}): AgentChatMessage =>
  ({ id: 'first', role: 'user', status: 'done', steps: [], content, ...extra })

describe('本地概括', () => {
  it('同一类任务保留文件名、批次、单元号等区别', () => {
    const attachment = { fileName: '复习材料.docx', filePath: 'C:\\私有目录\\复习材料.docx' }
    const request = '帮我把这个 Word 里的题导入本地题库'
    expect(localChatTitle(user(request, { attachments: [attachment] }))).toBe('导入 复习材料')
    expect(localChatTitle(user(request + '，建个「复习材料-第二次-001B」文件夹', { attachments: [attachment] }))).toBe('导入 复习材料 · 001B')
    expect(localChatTitle(user('你好，帮我看下英语的 Unit 6 听力作业，先别交'))).toBe('英语 Unit 6 听力作业')
    expect(localChatTitle(user('帮我把线上课程的作业做一下，先别交'))).toBe('线上课程作业')
    expect(localChatTitle(user('Please review the mobile release'))).toBe('review the mobile release')
  })

  it('只取用户可见内容，移除本地路径、账号、凭据、网址参数、图片及目录编号', () => {
    const folder = encodeFolderToken({ folderId: 88, folderName: '第一章', folderPath: '禁止外发/第一章' })
    const item = user('整理 ' + folder + ' https://u:pw@example.org/private?token=SECRET C:\\private\\notes.docx ' +
      'demo@example.org 13800000001 {{secret:site/example/password}} 密码：passcode', {
      attachments: [
        { fileName: 'C:\\private\\notes.docx', filePath: 'C:\\private\\notes.docx' },
        { fileName: 'screenshot', filePath: 'camera', imageUrl: 'data:image/png;base64,abc' },
      ],
      modelContent: '宿主指令', reasoning: '内部推理',
    })
    expect(titleTopic(item)).toEqual({ text: '整理 第一章 example.org', files: ['notes.docx'] })
    expect(titleTopic(user('标题'.repeat(4000))).text.length).toBeLessThanOrEqual(2000)
  })

  it('旧的 CLI 导航只保留站点，来源失效时不影响恢复历史', () => {
    const session = { id: 'cli', createdAt: 1, updatedAt: 2, title: 'CLI · browser_navigate',
      messages: [user('', { role: 'assistant', kind: 'tool', steps: [
        { id: 'step', kind: 'tool', name: 'browser_navigate', arguments: 'bad JSON', label: '打开网页', status: 'done' },
      ] })] } as AgentChatSession
    restoreChatTitle(session)
    expect(session.title).toBe('CLI · browser_navigate')
    session.messages[0].steps[0].arguments = JSON.stringify({ url: 'https://u:pw@example.org/p?a=b' })
    restoreChatTitle(session)
    expect(session.title).toBe('打开 example.org')
    expect(cliToolTitle('browser_navigate', { url: 'file:///C:/Users/test' })).toBe('CLI · browser_navigate')
    expect(cliToolTitle('other', {})).toBe('CLI · other')
  })

  it('拒绝解释、空标题、过长内容与敏感信息', () => {
    for (const output of ['新对话', '', '文字\n请继续', 'x'.repeat(37), '# 标题', '{"title":"测试"}',
      '密码=secret', 'https://bad.example/', '{{secret:site/test}}', 'demo@example.com']) {
      expect(parseChatTitle(output)).toBe('')
    }
    expect(parseChatTitle('标题：“整理第一章”。')).toBe('整理第一章')
  })
})
