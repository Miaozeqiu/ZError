import { expect, it } from 'vitest'
import { loginEntryUrl, loginTarget } from '../../src/services/agent/websiteLoginEntry'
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

it('only reads allow an index request without path', () => {
  const validate = (tool: typeof READ_AGENT_SKILL_FILE_TOOL | typeof WRITE_AGENT_SKILL_FILE_TOOL) =>
    validateToolCall([tool], { name: tool.function.name, arguments: JSON.stringify({ skill_id: 'chaoxing', content: 'test' }) })
  expect(validate(READ_AGENT_SKILL_FILE_TOOL)).toBeUndefined()
  expect(validate(WRITE_AGENT_SKILL_FILE_TOOL)).toContain('path')
})
