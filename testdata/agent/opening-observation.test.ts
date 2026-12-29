import { describe, expect, it, vi } from 'vitest'
import { asksAboutPage, openingObservation } from '../../src/services/agent/openingObservation'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

const url = 'https://example.test/board'
const tab = { id: 'this-tab', url, revision: 2, userControls: false }
const page = {
  url,
  observed_browser_id: tab.id,
  observation_id: 'call-1',
  observed_at: 42,
  snapshot: '- heading "目录" [ref=e1]\n- textbox "搜索" [ref=e2] value="私密内容"',
  refs: [{ locator: 'internal-only' }],
}

describe('a single in-scope host read before the first model request', () => {
  it.each([
    '只查当前表格中第七行',
    '这个页面有哪些项目？',
    '统计本页列表里的人数',
    'Summarize the current page.',
    '这张表上谁值班？',
  ])('explicit inspection %s', text => expect(asksAboutPage({ url, text })).toBe(true))
  it.each([
    '先等我授权，再告诉我当前页面里有几个人。',
    '你有权限查看这个页面吗？',
    '当前页面可以被你读取吗？',
    '你能看见当前页面吗？',
    '这页？',
    '只有我同意之后才能查看本页。',
    '查看当前页前先问我。',
    '仅凭聊天上下文解答，这张表上次有几个条目？',
    '查看本页时仅限本地，内容不可外传。',
    '查看本页，先把名字脱敏。',
    '你怎么知道当前页面的名字？',
    'Can you see this page?',
    'What tools could you use to read this page?',
    'Wait until I consent, then read the current page.',
    'After I give you permission, summarize this page.',
    'Summarize this page locally only.',
    'Use only our conversation to summarize the current page.',
    'Summarize this page after I give the go-ahead.',
    'Tell me what is on this page without sending its content to any external service.',
    '别看当前页，解释一下 http 原理',
    '不要读取这个页面',
    '别直接去读取当前页，解释一下浏览器是什么。',
    '不要把这个网页的内容发给模型，告诉我如何保护隐私。',
    '不要把当前页内容传给模型，我只想知道你能看到什么？',
    '只根据我们之前的对话，总结这个页面叫什么。',
    '请勿在后台查看当前页。',
    '这个页面禁止外发。你能回答什么？',
    'Show me the password on this page.',
    'What is my account number on this page?',
    'Do not automatically inspect this page. What can you normally do?',
    '查看本页后点击第二个按钮',
    '怎么实现页面滚动？',
    '你好',
    '查看当前页面的密码',
    '查看当前页面并登录',
    '本页填表后提交',
    '列出我之前提到的三门课',
    '只读 https://other.test 这页',
    '帮我看当前页面，随后下载文件',
    '如果我查看本页会怎样？',
    '当前表格如何修改？',
  ])('no speculative reads for %s', text => expect(asksAboutPage({ url, text })).toBe(false))
  it('excludes known sites, attachments, non-web and authentication URLs', () => {
    const goal = { url, text: '查看当前页面' }
    expect(asksAboutPage({ ...goal, hasAttachments: true })).toBe(false)
    expect(asksAboutPage({ ...goal, hasPriorContext: true })).toBe(false)
    for (const other of [
      'https://i.chaoxing.com/base',
      'zerror://home',
      'https://a:b@example.test',
      'https://example.test/login',
      'https://passport.example.test/',
      'https://example.test/?token=a',
      'https://example.test/?apiKey=a',
      'https://example.test/?%74oken=a',
      'https://example.test/?accessToken=a',
    ]) {
      expect(asksAboutPage({ ...goal, url: other })).toBe(false)
    }
  })
  it('uses the observation ID from the host, excluding entered values and private lookup metadata', async () => {
    const read = vi.fn().mockResolvedValue(page)
    const now = { ...tab }
    const receipt = await openingObservation(tab, () => now, read)
    expect(read).toHaveBeenCalledWith(tab.id)
    expect(receipt?.id).toBe('call-1')
    expect(receipt?.result).toContain('目录')
    expect(receipt?.result).not.toMatch(/私密内容|internal-only/)
    expect(receipt?.current()).toBe(true)
    now.revision++
    expect(receipt?.current()).toBe(false)
  })
  it.each([
    { ok: false },
    { busy: true },
    { protectedSnapshot: true },
    { sensitive: true },
    { captcha: true },
    { loginRequired: true },
    { httpStatus: 403 },
    { snapshotStale: true },
    { observed_browser_id: 'another' },
    { url: url + '/moved' },
    { snapshot: '' },
    { observation_id: '' },
  ])('does not inject unusable evidence %o', async flags => {
    expect(
      await openingObservation(
        tab,
        () => tab,
        async () => ({ ...page, ...flags }),
      ),
    ).toBeUndefined()
  })
  it.each([{ id: 'another' }, { userControls: true }, { url: url + '/moved' }])(
    'skips dispatch after user changes %o',
    async flags => {
      const read = vi.fn()
      expect(await openingObservation(tab, () => ({ ...tab, ...flags }), read)).toBeUndefined()
      expect(read).not.toHaveBeenCalled()
    },
  )
  it('skips an already protected page and checks for a takeover during the read', async () => {
    const read = vi.fn()
    rememberPageSnap(tab.id, { url, sensitive: true, title: '', refs: [], snapshot: 'blocked' })
    try {
      expect(await openingObservation(tab, () => tab, read)).toBeUndefined()
      expect(read).not.toHaveBeenCalled()
    } finally {
      invalidatePageSnap(tab.id)
    }
    const now = { ...tab }
    expect(
      await openingObservation(
        tab,
        () => now,
        async () => {
          now.revision++
          return page
        },
      ),
    ).toBeUndefined()
  })
})
