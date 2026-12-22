import { expect, it } from 'vitest'
import { browseEntryUrl, browseTarget, loginEntryUrl, loginTarget } from '../../src/services/agent/websiteLoginEntry'
import { READ_AGENT_SKILL_FILE_TOOL, WRITE_AGENT_SKILL_FILE_TOOL } from '../../src/services/agent/skillTools'
import { validateToolCall } from '../../src/services/agent/core/tools'

const site = { name: '学习通', host: 'chaoxing.com' }

it('only suggests an entry for an explicit login request with one exact site match', () => {
  expect(loginTarget('帮我登录下学习通', [site])).toBe(site)
  expect(loginTarget('请登录一下 chaoxing.com。', [site])).toBe(site)
  expect(loginTarget('登录学习通', [site, { ...site, host: 'other.example' }])).toBeUndefined()
  for (const goal of ['学习通登录了吗', '不要登录学习通', '帮我登录学习通然后看课程', '登录学习通？', '登录学习通，先别操作']) {
    expect(loginTarget(goal, [site])).toBeUndefined()
  }
})

it('only accepts a static HTTPS login entry in the installed package scope', () => {
  const entry = (entryUrl: string, host = site.host) => loginEntryUrl(JSON.stringify({ host, nodes: [{ id: 'login', entryUrl }] }), site.host)
  expect(entry('https://i.chaoxing.com/')).toBe('https://i.chaoxing.com/')
  expect(entry('https://i.chaoxing.com/', 'other.example')).toBeUndefined()
  for (const url of ['http://chaoxing.com/', 'https://chaoxing.com.example/', 'https://a@chaoxing.com/',
    'https://i.chaoxing.com/?token=fixture', 'https://i.chaoxing.com/#session', 'javascript:alert(1)']) {
    expect(entry(url)).toBeUndefined()
  }
})

it('普通浏览须明确点名唯一站点并要求访问或查看，保留网址和一般问答的原路径', () => {
  const other = { name: '我的课堂', host: 'academy.example' }
  const sites = [site, other]
  expect(browseTarget('帮我看看学习通 ZE适配验证-1221-2009 还有什么章节任务没做', sites)).toBe(site)
  expect(browseTarget('请在我的课堂查看本周任务', sites)).toBe(other)
  expect(browseTarget('我的课堂，帮我查一下课程进度。', sites)).toBe(other)
  expect(browseTarget('打开我的课堂', sites)).toBe(other)
  expect(browseTarget('查看学习通作业', [site, { ...site, host: 'other.example' }])).toBeUndefined()
  for (const goal of [
    '学习通是什么？', '学习通怎么查课程？', '帮我看看学习通是什么', '不要打开学习通', '请登录学习通',
    '打开学习通和我的课堂', '看看学习通和我的课堂的作业', '请访问学习通 https://example.com/lesson',
    '帮我看看学习通 i.chaoxing.com/courses', '打开陌生网站', '帮我总结这段关于学习通的文字',
  ]) expect(browseTarget(goal, sites), goal).toBeUndefined()
})

it('只认唯一的站内静态非登录入口，空间和登录节点可共用同一根地址', () => {
  const root = 'https://i.chaoxing.com/'
  const login = { id: 'login', entryUrl: root }
  const space = { id: 'space', entryUrl: root }
  const resolve = (nodes: object[], host = site.host) => browseEntryUrl(JSON.stringify({ host, nodes }), site.host)
  expect(resolve([login, space])).toBe(root)
  expect(resolve([login])).toBeUndefined()
  expect(resolve([space], 'other.example')).toBeUndefined()
  expect(resolve([space, { id: 'courses', entryUrl: root + 'courses' }])).toBeUndefined()
  expect(resolve([{ id: 'space', path: root }])).toBeUndefined()
  expect(resolve([{ id: 'signin', entryUrl: root }])).toBeUndefined()
  for (const entryUrl of ['https://chaoxing.com.evil.example/', 'https://example@chaoxing.com/',
    'http://chaoxing.com/', 'https://i.chaoxing.com:8443/', root + 'login', root + 'logout',
    root + '?token=fixture', root + '#session', 'javascript:alert(1)']) {
    expect(resolve([{ id: 'space', entryUrl }]), entryUrl).toBeUndefined()
  }
})

it('only reads allow an index request without path', () => {
  const validate = (tool: typeof READ_AGENT_SKILL_FILE_TOOL | typeof WRITE_AGENT_SKILL_FILE_TOOL) =>
    validateToolCall([tool], { name: tool.function.name, arguments: JSON.stringify({ skill_id: 'chaoxing', content: 'test' }) })
  expect(validate(READ_AGENT_SKILL_FILE_TOOL)).toBeUndefined()
  expect(validate(WRITE_AGENT_SKILL_FILE_TOOL)).toContain('path')
})
