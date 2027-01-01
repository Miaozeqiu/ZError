import { describe, expect, it } from 'vitest'
import type { AgentChatMessage } from '../../src/services/agent/chatTypes'
import { newRun } from '../../src/services/agent/core/run'
import { taskStateContext } from '../../src/services/agent/core/taskContext'
import { buildModelHistory } from '../../src/services/agent/modelHistory'
import { recoveryMode, resumableTurn, taskGoalMessages } from '../../src/services/agent/taskGoals'
import { recoveryPrompt, turnRecovery } from '../../src/services/agent/turnContext'

const original = '帮我查看《大学英语》2.4 的作业'
const user = (id: string, content: string): AgentChatMessage => ({ id, role: 'user', content, status: 'done', steps: [] })
const answer = (id: string, goalMessageId = 'u1'): AgentChatMessage => ({
  id, role: 'assistant', content: '已完成《错误课程》8.8', status: 'stopped', steps: [],
  run: { ...newRun(id, 1), status: 'interrupted', goalMessageId },
})

describe('同一任务的恢复、浏览器目标和用户约束', () => {
  it('首个 token 前停止也要在旧请求和更正之间保留中断记录，不虚构工具或改写对话', () => {
    const stopped = { ...answer('a1'), content: '' }
    const inputs = [user('u1', original), stopped, user('u2', '接着看 2.5 的那项')]
    const replay = buildModelHistory(inputs)
    expect(replay.map(row => row.role)).toEqual(['user', 'assistant', 'user'])
    expect(replay[1].content).toContain('本轮已中断')
    expect(replay[1].tool_calls).toBeUndefined()
    expect(stopped.content).toBe('')
    stopped.content = '已读取材料'
    expect(buildModelHistory(inputs)[1].content).toBe(stopped.content)
    stopped.content = ''
    stopped.run!.status = 'completed'
    expect(buildModelHistory(inputs)).toHaveLength(2)
  })

  it('第一次执行工具前中断不假定本地或网页任务，用过网页才强制重读', () => {
    const stopped = { ...answer('a1'), content: '' }
    const inputs = [user('u1', original), stopped]
    stopped.run!.usedBrowser = false
    const prompt = () => recoveryPrompt(turnRecovery(inputs, 'resume'), inputs)
    expect(prompt()).toContain('用户原目标')
    expect(prompt()).not.toMatch(/本地任务|browser_get_page/)
    stopped.run!.usedBrowser = true
    expect(prompt()).toContain('browser_get_page')
  })

  it.each(['继续吧', '继续，快一点', '麻烦你继续', '继续，还是只看，别提交', '接着来，网络好了', '请再试一次', '接着看 2.5 的那项，还是只看，别提交'])(
    '恢复未完成请求时保留原目标和用户更正 — %s', text => {
      const source = user('u1', original)
      const prior = turnRecovery([source, answer('a1')], recoveryMode(text))
      expect(prior.goalHistory).toEqual([source])
      expect(prior.recovery?.goalMessageId).toBe(source.id)
    },
  )

  it('重启后只用同一目标的真实用户消息，归档的内容仅补一次，保留标识和顺序', () => {
    const updated = '继续，只看 2.5，别提交'
    const messages: AgentChatMessage[] = [
      user('u0', '打开《高等数学》1.1'), answer('a0', 'u0'),
      user('u1', original), answer('a1'),
      { ...user('event', '自动播放 9.9'), kind: 'watch' }, answer('aw'),
      user('u2', updated), answer('a2'),
    ]
    const recovery = turnRecovery(messages, recoveryMode('继续，快一点'))
    expect(taskGoalMessages(messages, 'a2').map(m => m.id)).toEqual(['u1', 'u2'])
    const prompt = recoveryPrompt(recovery, [])
    expect(prompt).toContain(JSON.stringify([{ id: 'u1', request: original }, { id: 'u2', request: updated }]))
    expect(prompt).not.toMatch(/高等数学|错误课程|自动播放/)
    const kept = recoveryPrompt(recovery, [messages[2]])
    expect(kept).not.toContain(original)
    expect(kept).toContain(updated)
    expect(recoveryPrompt(recovery, messages)).not.toContain(updated)
  })

  it('运行中补充方式保留任务，新问题、换目标、完成后不复用旧范围', () => {
    const messages = [user('u1', original), answer('a1')]
    const start = (text: string, steer = false) => turnRecovery(messages, recoveryMode(text, steer)).goalHistory
    expect(start('速度再快点', true)).toEqual([messages[0]])
    expect(start('继续，对照“只导入第二份”这个例句')).toEqual([messages[0]])
    expect(start('继续，查找《换个任务》')).toEqual([messages[0]])
    expect(start('解释一下 `放弃第一份`', true)).toEqual([messages[0]])
    expect(start('当前网页标题是什么？')).toEqual([])
    expect(start('换个任务')).toEqual([])
    messages[1].run!.status = 'completed'
    expect(start('继续')).toEqual([])
  })

  it.each([
    ...['云港与灯塔', 'C++ 实践 A-17', 'Web 3.0 设计', '视频剪辑入门', '测试方法与实践'].map(name => [
      '查一下' + name + ' 2.4 的作业', '继续，改看 2.5 的作业',
    ]),
    ['查看《作业、视频与测试 3.0》2.4 的章节任务', '继续，换一门课'],
    ['对比《晨曦》2.4 与《远航》3.5 的作业', '继续，别点“提交”'],
    ['查看「海图 3.0」2.4 的作业', '继续，客户端版本是 4.2'],
    ['查一下云港 2.4 和 2.5 的作业', '继续，排除 2.4'],
    ['查一下图形设计 3.0 基础 2.4 的作业，只看文字，别提交', '接着看《图形设计 3.0 进阶》2.5 的作业'],
    [original, '继续，1.5 倍速，目标 95.5 分，已完成 40.9%'],
    [original, '继续，别看 2.4，改看 2.5'],
    [original, '继续，改看《高等数学》的作业'],
    [original, '继续，查看整门课程的作业'],
    ['查看未完成订单，金额 2.4 元', '继续'],
    ['查看《迁移手册》2.4 的测试日志', '继续'],
    ['检查 2.4 版本的测试结果', '继续'],
    ['查看历史记录', '继续'],
  ])('按原话传递目标和修正，不从名称、版本或动作猜范围 — %s / %s', (request, amendment) => {
    const current = answer('a2')
    current.run!.recoveredFrom = 'a1'
    const messages = [user('u1', request), answer('a1'), user('u2', amendment), current]
    const history = buildModelHistory(messages.slice(0, -1)).filter(row => row.role === 'user')
    expect(history.map(row => row.content)).toEqual(['【消息ID：u1】\n' + request, '【消息ID：u2】\n' + amendment])
    const state = taskStateContext({ id: 's', title: '', browserId: 'b', createdAt: 1, updatedAt: 1, messages }, 'a2')
    expect(state).toContain('"goalMessageId":"u1"')
    expect(state).toContain('"latestRequestId":"u2"')
    expect(state).toContain('保留未撤销的限制')
    expect(state).not.toMatch(/目标小节|对象名称|名称线索|错误课程|\d+\.\d+/)
    expect(state).not.toContain(request)
    expect(state).not.toContain(amendment)
  })

  it.each(['继续教育怎么报名', '继续是什么意思？', '恢复出厂设置的英文怎么说', '重试按钮在哪', '请再试是什么意思',
    '翻译“换个任务”', '在正文中搜索放弃第一份', '请整理这句“只做第二个”', 'continue reading?'])(
    '独立问答不会因提到续跑或取消而激活上次任务 — %s', content => {
      expect(recoveryMode(content)).toBe('new')
    },
  )

  it('只允许从最后一条未完成的交互回复继续，忽略过期按钮和后台消息', () => {
    const inputs = [user('u1', original), answer('a1')]
    expect(resumableTurn(inputs)).toBe('a1')
    expect(resumableTurn([user('other', original), answer('a1')])).toBeUndefined()
    for (const kind of ['watch', 'tool'] as const) {
      const other = [{ ...inputs[0], kind }, inputs[1]]
      expect(resumableTurn(other)).toBeUndefined()
      expect(taskGoalMessages(other, 'a1')).toEqual([])
      expect(turnRecovery(other, 'resume').recovery).toBeUndefined()
    }
    const unsent = [{ ...inputs[0], inputUnavailable: true as const }, inputs[1]]
    expect(resumableTurn(unsent)).toBeUndefined()
    expect(turnRecovery(unsent, 'resume').recovery).toBeUndefined()
    expect(buildModelHistory(unsent).some(row => row.role === 'user')).toBe(false)
    inputs[1].run!.status = 'completed'
    expect(resumableTurn(inputs)).toBeUndefined()
  })

  it('更换目标保留待核对的写操作，不保留旧业务目标或清单', () => {
    const last = answer('a1')
    last.run!.operations.push({ id: 'op', state: 'uncertain', browserId: 'b', tool: 'browser_click', sequence: 1, at: 1 })
    const prior = turnRecovery([user('u1', original), last], recoveryMode('换个任务'))
    expect(prior.goalHistory).toEqual([])
    expect(prior.recoveryMessage).toBeUndefined()
    expect(newRun('next', 2, prior.checkpoint).operations[0]).toMatchObject({ id: 'op', state: 'uncertain' })
  })
})
