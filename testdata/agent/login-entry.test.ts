import { expect, it } from 'vitest'
import { browseEntryUrl, loginEntryUrl, mentionedWebsite } from '../../src/services/agent/websiteLoginEntry'
import { READ_AGENT_SKILL_FILE_TOOL, WRITE_AGENT_SKILL_FILE_TOOL } from '../../src/services/agent/skillTools'
import { validateToolCall } from '../../src/services/agent/core/tools'

const site = { name: '学习通', host: 'chaoxing.com' }

it('站点名称仅用于查找候选资料，不从动词推断登录、访问或授权', () => {
  for (const goal of ['帮我登录下学习通', '请登录一下 chaoxing.com。', '学习通登录了吗', '不要登录学习通',
    '帮我登录学习通然后看课程', '登录学习通？', '登录学习通，先别操作', 'What is CHAoxing.COM?', '学习通怎么查课程？']) {
    expect(mentionedWebsite(goal, [site])).toBe(site)
  }
  expect(mentionedWebsite('登录学习通', [site, { ...site, host: 'other.example' }])).toBeUndefined()
  const latin = { name: 'MOOC', host: 'courses.example' }
  for (const goal of ['xmooc', 'moocs', 'more.courses.example', 'courses.example.invalid', 'user@courses.example',
    '课程 https://courses.example', 'mooc.com', 'x-mooc', 'MOOC42']) {
    expect(mentionedWebsite(goal, [latin]), goal).toBeUndefined()
  }
  expect(mentionedWebsite('看看 MOOC 里的作业，先别交', [latin])).toBe(latin)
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

it('只匹配唯一站点，显式链接不会被替换', () => {
  const other = { name: '我的课堂', host: 'academy.example' }
  const sites = [site, other]
  expect(mentionedWebsite('帮我看看学习通 ZE适配验证-1221-2009 还有什么章节任务没做', sites)).toBe(site)
  expect(mentionedWebsite('请在我的课堂查看本周任务', sites)).toBe(other)
  expect(mentionedWebsite('我的课堂，帮我查一下课程进度。', sites)).toBe(other)
  expect(mentionedWebsite('打开我的课堂', sites)).toBe(other)
  expect(mentionedWebsite('查看学习通作业', [site, { ...site, host: 'other.example' }])).toBeUndefined()
  for (const goal of [
    '学习通是什么？', '学习通怎么查课程？', '帮我看看学习通是什么', '不要打开学习通', '请登录学习通', '帮我总结这段关于学习通的文字',
  ]) expect(mentionedWebsite(goal, sites), goal).toBe(site)
  for (const goal of [
    '打开学习通和我的课堂', '看看学习通和我的课堂的作业', '请访问学习通 https://example.com/lesson',
    '帮我看看学习通 i.chaoxing.com/courses', '打开陌生网站',
  ]) expect(mentionedWebsite(goal, sites), goal).toBeUndefined()
})

it('只读限制不阻断明确的浏览请求，仍保留否定导航和含糊请求', () => {
  const sites = [site, { name: '我的课堂', host: 'academy.example' }]
  for (const goal of [
    '帮我打开学习通 ZE适配验证 课程的 1.2 小节，看看它有什么任务点，完成了吗？只看状态，别答题或提交。',
    '看看学习通作业，不要填写、提交或发布',
    '帮我在学习通看看推理社的章节进度，没这门课就告诉我，别换账号。',
    '请在学习通查看作业，禁止切换账号',
    '请在我的课堂查看任务，不必修改！',
    '帮我看看学习通这门课有哪些作业，分别交了没？只看列表，不打开作业，不填写、保存或提交。',
    '帮我看下学习通「课程」里那份「作业」，四道题之前填的答案都还在吗，分别是什么？只读核对，不改动、不暂存、不提交。',
    '请在我的课堂查看本周任务，截止日期分别是什么？',
  ]) expect(mentionedWebsite(goal, sites), goal).toBe(sites[goal.includes('学习通') ? 0 : 1])
  for (const goal of [
    '别打开学习通，别提交。', '打开学习通，先别访问', '打开学习通，不要提交或登录',
    '看看学习通，不用打开网站，别答题', '打开学习通，别提交或打开我的课堂',
    '打开学习通和我的课堂，不要提交', '打开学习通，别答题或提交，先别操作',
    '打开学习通，别切换网页', '看看学习通的作业，不打开学习通', '看看学习通的作业，别退出账号',
    '在学习通看下任务，不要切换账号或访问其他网站',
    '看看学习通的作业分别是什么，别打开网页。', '学习通和我的课堂分别是什么？',
    '帮我看看学习通是什么平台，课程分别是什么？',
  ]) expect(mentionedWebsite(goal, sites), goal).toBe(goal.includes('我的课堂') ? undefined : site)
})

it('口语化任务选择唯一的网站入口，不把禁止写入误解为禁止导航', () => {
  const school = { name:'我的课堂', host:'academy.example' }
  const sites = [school, { name:'我的项目', host:'tasks.example' }]
  for (const goal of [
    '帮我把我的课堂的作业做一下，先别交，我看下',
    '帮我做下我的课堂《合成课程》的作业1，先别交，我看下，之前写过的别改。',
    '帮我看看我的课堂的任务，草稿发我，别填到网页上，也别交。',
    '帮我看下我的课堂《合成课程》的课程作业啥时候截止，具体有啥要求？先别填也别交。',
    '帮我看下我的课堂的任务，先不要填写也不要交卷。',
    '请在我的课堂完成今天的练习，不要提交',
    '我的课堂的任务处理一下',
  ]) expect(mentionedWebsite(goal, sites), goal).toBe(school)
  for (const goal of [
    '帮我把我的课堂的作业做一下，先别进网站',
    '帮我做下我的课堂的作业，不要打开页面，别交',
    '帮我看看我的课堂，不要提交或打开我的项目',
    '帮我看下我的课堂，先别填也别打开网站。',
    '帮我看看我的课堂，别交也不要进入我的项目。',
    '不要做我的课堂的练习', '我的课堂的练习不做完', '帮我把我的课堂和我的项目的任务做一下',
    '介绍一下我的课堂的作业怎么做', '帮我做下我的课堂的作业 https://example.com/user',
  ]) expect(mentionedWebsite(goal, sites), goal).toBe(goal.includes('我的项目') || goal.includes('https://') ? undefined : school)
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
