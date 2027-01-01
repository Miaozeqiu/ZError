import { describe, expect, it } from 'vitest'
import { inspectEvalScript } from '../../src/services/agent/browserEvalGuard'
import {
  classifyBrowserPage,
  displaySiteName,
  evalPolicyForPage,
  formatBrowserLiveContext,
  formatSlimRefs,
  readBrowserLoop,
  recipeForPage,
  shouldAttachLiveRefs,
} from '../../src/services/agent/browserLoop'
import { lastSiteCard } from '../../src/services/browser/abstractions'

const space = 'https://i.chaoxing.com/base'
const course = 'https://mooc2-ans.chaoxing.com/mycourse/stu?courseid=1&clazzid=2&cpi=3'
const player = 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1&courseId=1'
const login = 'https://passport2.chaoxing.com/login?fid=&newversion=true'
const home = 'http://localhost:1420/browser-home.html'

describe('browser task provenance', () => {
  it.each([course, player, login, 'https://example.test/'])('网页和阶段清单不能替用户选择课程或任务 %s', url => {
    const page = { url, sessionId: 'a' }
    const loop = readBrowserLoop(page)
    expect(loop).not.toHaveProperty('focus')
    expect(loop).not.toHaveProperty('intent')
    expect(loop.recipe).not.toMatch(/点播放|点「章节」/)
    const live = formatBrowserLiveContext({ ...page,
      todos: [{ text: '读取并提交《示例》2.4 的作业', status: 'pending' }], todosInTaskContext: true })
    expect(live).not.toMatch(/名称线索|课=|【目标】|【任务清单】|示例|读取并提交/)
  })
})

describe('browser page loop', () => {
  it('常规网页只提供现场信息，已有宿主清单时不重复列出', () => {
    const page = { url: 'https://example.test/', sessionId: 'plain-browser' }
    const live = formatBrowserLiveContext(page)
    expect(live).toContain(page.url)
    expect(live).not.toMatch(/当前是当前站|【旁白】|【任务清单】|【建议】建议|经验=本站/)
    const todos = [{ id: '1', text: '查看课程进度', status: 'pending' as const }]
    expect(formatBrowserLiveContext({ ...page, todos, todosInTaskContext: true })).not.toContain(todos[0].text)
    expect(formatBrowserLiveContext({ ...page, todos, role: 'execute' })).toContain(todos[0].text)
  })

















  it('缺少站点身份不能默认套学习通，缺少播放目标不能默认要求播放', () => {
    const unknownSite = recipeForPage({ kind: 'space' })
    expect(unknownSite).not.toContain('chaoxing')
    expect(unknownSite).not.toContain('我学的课')
    const inspectCourse = recipeForPage({ kind: 'course', siteId: 'chaoxing' })
    expect(inspectCourse).not.toContain('点「章节」')
    const inspectPlayer = recipeForPage({ kind: 'player', siteId: 'demo' })
    expect(inspectPlayer).not.toContain('browser_watch')
    expect(inspectPlayer).not.toContain('点播放')
  })







  it('旁白带瘦可点 refs，有卡也带', () => {
    lastSiteCard.value = null
    expect(shouldAttachLiveRefs(login, false)).toBe(true)
    expect(shouldAttachLiveRefs('https://www.zjooc.cn/login', false)).toBe(true)
    expect(shouldAttachLiveRefs(player, true)).toBe(true)
    const control = (id: string, role: string, name: string) => ({ id, role, name, locator: { by: 'css' as const, value: '#' + id } })
    const slim = formatSlimRefs([
      control('e1', 'textbox', '手机号'),
      control('e2', 'textbox', '密码'),
      control('e3', 'button', '登录'),
      control('e4', 'heading', '欢迎'),
      { ...control('e5', 'button', '下一页'), disabled: true },
    ], 12)
    expect(slim).toContain('【页面控件】')
    expect(slim).toContain('e1:textbox「手机号」')
    expect(slim).toContain('e3:button「登录」')
    expect(slim).not.toContain('heading')
    expect(slim).not.toContain('e5')
    expect(slim).not.toContain('browser_find')
    const capped = formatSlimRefs([
      control('e1', 'button', '第一项'),
      control('e2', 'button', '第二项'),
    ], 1)
    expect(capped).toContain('browser_find')
    expect(capped).not.toContain('第二项')
    const live = formatBrowserLiveContext({
      url: login,
      sessionId: 's',
      refs: [
        control('e1', 'textbox', '用户名'),
        control('e2', 'button', '登录'),
      ],
    })
    expect(live).toContain('【页面控件】')
    expect(live).toContain('e1:textbox')
    const scoped = formatBrowserLiveContext({
      url: login,
      sessionId: 's',
      refs: [control('e1', 'textbox', '用户名')],
      preferSiteTools: true,
    })
    expect(scoped).toContain('直接使用对应站点工具')
    expect(scoped).not.toContain('【页面控件】')
    lastSiteCard.value = {
      ok: true,
      page: 'player',
      role: 'study',
      handles: [{ kind: 'play', label: '播放' }],
    }
    const blocked = formatBrowserLiveContext({
      url: player,
      sessionId: 's',
      refs: [control('e9', 'button', '播放')],
    })
    expect(blocked).toContain('【页面控件】')
    expect(blocked).toContain('e9:button')
    lastSiteCard.value = null
  })





  it('播放页 eval 只读，未知页可写', () => {
    expect(evalPolicyForPage('player')).toBe('read')
    expect(evalPolicyForPage('space')).toBe('full')
    expect(evalPolicyForPage('login')).toBe('full')
    expect(evalPolicyForPage('unknown')).toBe('full')
    expect(inspectEvalScript('return document.title', 'read')).toBeNull()
    expect(inspectEvalScript('video.play()', 'read')).toMatch(/只读/)
  })
})

describe('eval guard', () => {
  it('播放页 eval 改走播放工具', () => {
    expect(inspectEvalScript('return document.title', 'deny')).toMatch(/播放页/)
  })

  it('拦 contentDocument 和改 location', () => {
    expect(inspectEvalScript('iframe.contentDocument.querySelector("a")', 'full')).toMatch(/contentDocument/)
    expect(inspectEvalScript("location.href = 'https://x'", 'full')).toMatch(/location/)
  })

  it('空间页允许只读，拒绝 click', () => {
    expect(inspectEvalScript('return document.title', 'read')).toBeNull()
    expect(inspectEvalScript('document.querySelector("a").click()', 'read')).toMatch(/只读/)
  })
})

