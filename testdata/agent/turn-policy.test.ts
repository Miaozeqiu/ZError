import { expect, it, vi } from 'vitest'
import { createTurnToolPolicy } from '../../src/services/agent/toolPolicy'
import { createWebReplyReview } from '../../src/services/agent/replyReview'

const request = (name: string, args = '{}') => ({ name, arguments: args })
const fn = (name: string, args = '{}') => ({ function: request(name, args) })

it('凭据注册优先，站点安装、工具发现和读技能按顺序处理，独立文件读取不占浏览器', () => {
  const policy = createTurnToolPolicy()
  const register = fn('protect_credentials')
  const calls = [fn('browser_get_page'), fn('get_file_info'), register]
  expect(policy.prepare(calls)).toEqual([register, calls[0], calls[1]])
  const locked = policy.batch(calls.map(call => call.function.name))
  expect(new Set(calls.map(call => locked.lockFor(call.function.name))).size).toBe(1)
  const install = policy.batch(['browser_navigate', 'install_website_repository', 'read_agent_skill_file', 'load_agent_tools'])
  expect(install.lockFor('read_agent_skill_file')).toBe(install.lockFor('browser_navigate'))
  expect(install.lockFor('load_agent_tools')).toBe(install.lockFor('install_website_repository'))
  expect(install.lockFor('get_file_info')).toBe('')
})

it('同一批的等价写入共享回执，顺序不同的题目、不同的参数和下一批写入仍分开', async () => {
  const policy = createTurnToolPolicy()
  const batch = policy.batch(['save_questions', 'list_folders'])
  expect(batch.lockFor('save_questions')).toBe(batch.lockFor('list_folders'))
  const save = vi.fn(async () => '{"ok":true}')
  const a = request('save_questions', '{"questions":[{"a":1,"b":2},3],"folder_id":4}')
  const b = request('save_questions', '{"folder_id":4,"questions":[{"b":2,"a":1},3]}')
  const c = request('save_questions', '{"folder_id":4,"questions":[3,{"b":2,"a":1}]}')
  const d = request('save_questions', '{"__proto__":{},"folder_id":4,"questions":[{"a":1,"b":2},3]}')
  const result = await Promise.all([a, b, c, d].map(call => batch.execute(call, save)))
  expect(result).toHaveLength(4)
  expect(save).toHaveBeenCalledTimes(3)
  batch.finish()
  await policy.batch(['save_questions']).execute(a, save)
  expect(save).toHaveBeenCalledTimes(4)
})

it('读取失败可以修正重试，重复只读查询在同批共享一次执行，目录写入后立即失效', async () => {
  const policy = createTurnToolPolicy()
  const call = fn('list_folders')
  for (const failure of ['{"ok":false}', '{"denied":true}', '{"error":"retry"}', 'Error: timeout']) {
    const read = policy.batch(['list_folders'])
    await read.execute(call.function, async () => failure)
    read.finish()
    expect(policy.prepare([call])).toEqual([call])
  }
  const query = vi.fn(async () => '{"ok":true}')
  const read = policy.batch(['list_folders', 'list_folders'])
  await Promise.all([read.execute(call.function, query), read.execute(call.function, query)])
  read.finish()
  expect(query).toHaveBeenCalledOnce()
  expect(policy.prepare([call])).toEqual([])
  expect(policy.prepare([fn('create_folder'), call])).toHaveLength(2)
  const write = policy.batch(['list_folders', 'create_folder', 'list_folders'])
  await write.execute(call.function, query)
  await write.execute(request('create_folder'), async () => '{"ok":true}')
  await write.execute(call.function, query)
  expect(query).toHaveBeenCalledTimes(3)
  write.finish()
  expect(policy.prepare([call])).toEqual([call])
})

it('截止时间审查只修改收尾摘要，不改变动作参数、原始工具数据或无网页证据的回答', () => {
  const policy = createWebReplyReview('查一下登记截止时间')
  const summary = '登记截止时间是 2027-01-24。'
  const args = JSON.stringify({ status: 'done', summary, document: summary })
  expect(policy.active).toBe(false)
  expect(policy.check(summary)).toBe(summary)
  policy.observe('browser_get_page', JSON.stringify({ url: 'https://example.org', snapshot: '- row "登记 截止时间：尚未公布"' }))
  expect(policy.active).toBe(true)
  const finish = JSON.parse(policy.checkArguments('browser_finish', args))
  expect(finish.summary).not.toContain('2027-01-24')
  expect(finish.summary).toBe(policy.check(summary))
  expect(finish.document).toBe(summary)
  expect(policy.checkArguments('browser_type', args)).toBe(args)
  expect(policy.checkArguments('browser_finish', '{')).toBe('{')
})
