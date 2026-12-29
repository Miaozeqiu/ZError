import { afterEach, describe, expect, it } from 'vitest'
import {
  browserTaskFocus, browserTaskIntent, browserTaskTargets, clearBrowserTaskIntent, rememberBrowserTaskIntent,
} from '../../src/services/agent/browserTask'
import type { AgentChatMessage } from '../../src/services/agent/chatTypes'
import { recoveryScope } from '../../src/services/agent/browserTaskScope'
import { newRun } from '../../src/services/agent/core/run'
import { taskStateContext } from '../../src/services/agent/core/taskContext'
import { buildModelHistory } from '../../src/services/agent/modelHistory'
import { recoveryMode, taskGoalMessages } from '../../src/services/agent/taskGoals'
import { recoveryPrompt, turnRecovery } from '../../src/services/agent/turnContext'

const original = '帮我查看《大学英语》2.4 的作业'
const memory = (id = 's') => [browserTaskIntent(id), browserTaskFocus(id), browserTaskTargets(id)]
const user = (id: string, content: string): AgentChatMessage => ({ id, role: 'user', content, status: 'done', steps: [] })
const answer = (id: string, goalMessageId = 'u1'): AgentChatMessage => ({
  id, role: 'assistant', content: '已完成《错误课程》8.8', status: 'stopped', steps: [],
  run: { ...newRun(id, 1), status: 'interrupted', goalMessageId },
})

describe('同一任务的恢复、浏览器目标和用户约束', () => {
  afterEach(() => clearBrowserTaskIntent())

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

  it.each(['继续吧', '继续，快一点', '麻烦你继续', '继续，还是只看，别提交', '接着来，网络好了', '请再试一次'])(
    '换种话术仍保留原课名、章节和意图 — %s', text => {
      rememberBrowserTaskIntent('s', original)
      expect(recoveryMode(text)).toBe('resume')
      rememberBrowserTaskIntent('s', text)
      expect(memory()).toEqual(['homework', '大学英语', ['2.4']])
    },
  )

  it('重启后只用同一目标的用户消息重建，更新章节，保留新增限制', () => {
    const messages = [
      user('u0', '打开《高等数学》1.1'), answer('a0', 'u0'),
      user('u1', original), answer('a1'),
      user('u2', '继续，只看 2.5，别提交'), answer('a2'),
    ]
    const recovery = turnRecovery(messages, recoveryMode('继续，快一点'))
    expect(taskGoalMessages(messages, 'a2').map(m => m.id)).toEqual(['u1', 'u2'])
    rememberBrowserTaskIntent('s', '继续，快一点', recovery.goalHistory)
    expect(memory()).toEqual(['homework', '大学英语', ['2.5']])
    const prompt = recoveryPrompt(recovery, [])
    expect(prompt).toContain(original)
    expect(prompt).toContain('2.5，别提交')
    expect(prompt).not.toMatch(/高等数学|错误课程/)
    const kept = recoveryPrompt(recovery, [messages[2]])
    expect(kept).not.toContain(original)
    expect(kept).toContain('2.5，别提交')
  })

  it('用户主动补充的方式不要求以继续开头，换目标、换课、完成后不复用旧范围', () => {
    const messages = [user('u1', original), answer('a1')]
    const start = (text: string, steer = false) => {
      const prior = turnRecovery(messages, recoveryMode(text, steer))
      rememberBrowserTaskIntent('s', text, prior.goalHistory)
      return memory()
    }
    expect(start('速度再快点', true)).toEqual(['homework', '大学英语', ['2.4']])
    expect(start('继续，改看《高等数学》的作业')).toEqual(['homework', '高等数学', []])
    expect(start('继续，查看整门课程的作业')).toEqual(['homework', '大学英语', []])
    expect(start('当前网页标题是什么？')).toEqual(['unknown', '', []])
    expect(start('换个任务')).toEqual(['unknown', '', []])
    rememberBrowserTaskIntent('s', original)
    messages[1].run!.status = 'completed'
    expect(start('继续')).toEqual(['unknown', '', []])
  })

  it.each(['云港与灯塔', 'C++ 实践 A-17', 'Web 3.0 设计', '视频剪辑入门', '测试方法与实践'])(
    '按语句中的名称定位任意课程，名称里的数字和动词不改变任务 — %s', name => {
      const request = `查一下${name} 2.4 的作业`
      rememberBrowserTaskIntent('s', request)
      expect(memory()).toEqual(['homework', name, ['2.4']])
      rememberBrowserTaskIntent('s', '继续，改看 2.5 的作业')
      expect(memory()).toEqual(['homework', name, ['2.5']])
      rememberBrowserTaskIntent('s', '继续，改看另一个目标的作业')
      expect(memory()).toEqual(['homework', '另一个目标', []])
    },
  )

  it('不把名称中的动作、数字或范围解析为要求，换课后不带入上一门的范围', () => {
    const request = '查看《作业、视频与测试 3.0》2.4 的章节任务'
    rememberBrowserTaskIntent('s', request)
    expect(memory()).toEqual(['play', '作业、视频与测试 3.0', ['2.4']])
    rememberBrowserTaskIntent('s', '继续，换一门课')
    expect(memory().slice(1)).toEqual(['', []])
    rememberBrowserTaskIntent('s', '继续，改看云港与灯塔的作业', [{ content: '查一下 2.4 的作业' }])
    expect(memory()).toEqual(['homework', '云港与灯塔', []])
  })

  it('同一条请求包含不同对象时不替用户选第一门课，也不合并章节范围', () => {
    const request = '对比《晨曦》2.4 与《远航》3.5 的作业'
    rememberBrowserTaskIntent('s', request)
    expect(memory().slice(1)).toEqual(['', []])
    expect(recoveryScope([{ content: request }, { content: '继续' }])).toBe('')
  })

  it('引号里的按钮、否定的切换和版本号不能覆盖原范围', () => {
    rememberBrowserTaskIntent('s', '查看「海图 3.0」2.4 的作业')
    for (const text of ['继续，别点“提交”', '继续，不要换一门课', '继续，客户端版本是 4.2']) {
      rememberBrowserTaskIntent('s', text)
      expect(memory()).toEqual(['homework', '海图 3.0', ['2.4']])
    }
    rememberBrowserTaskIntent('s', '继续，别看 2.4，改看 2.5')
    expect(memory()).toEqual(['homework', '海图 3.0', ['2.5']])
  })

  it('同一门课的多个小节不并入名称，泛指作业不改写目标', () => {
    rememberBrowserTaskIntent('s', '查一下云港 2.4 和 2.5 的作业')
    expect(memory()).toEqual(['homework', '云港', ['2.4', '2.5']])
    rememberBrowserTaskIntent('s', '继续，查看还有多少作业')
    expect(memory()).toEqual(['homework', '云港', ['2.4', '2.5']])
    rememberBrowserTaskIntent('s', '继续，排除 2.4')
    expect(memory()).toEqual(['homework', '云港', ['2.5']])
    rememberBrowserTaskIntent('s', '继续，别看 2.5')
    expect(browserTaskTargets('s')).toEqual([])
  })

  it('恢复时用用户指定的名称和更正后的小节共同定位，换对象后不沿用旧名称', () => {
    const initial = { content: '查一下图形设计 3.0 基础 2.4 的作业，只看文字，别提交' }
    const resume = { content: '继续，改看 2.5' }
    const scope = recoveryScope([initial, resume])
    expect(scope).toContain('"图形设计 3.0 基础"')
    expect(scope).toContain('本轮目标小节为 2.5。')
    expect(scope).not.toContain('2.4')
    const changed = recoveryScope([initial, resume, { content: '接着看《图形设计 3.0 进阶》2.5 的作业' }])
    expect(changed).toContain('"图形设计 3.0 进阶"')
    expect(changed).not.toContain('基础')
    expect(recoveryScope([initial, { content: '继续，换一门课' }])).toBe('')
    expect(recoveryScope([{ content: '查一下 2.4 的作业' }, resume])).not.toContain('对象名称')
  })

  it.each(['查看未完成订单，金额 2.4 元', '查看《迁移手册》2.4 的测试日志', '检查 2.4 版本的测试结果', '查看历史记录'])(
    '非课程任务不触发课程导航或章节约束 — %s', content => {
      rememberBrowserTaskIntent('s', content)
      expect(browserTaskIntent('s')).toBe('unknown')
      expect(browserTaskTargets('s')).toEqual([])
      expect(recoveryScope([{ content }, { content: '继续' }])).toBe('')
    },
  )

  it('把更正后的范围交给模型，不再把旧章节作为本轮目标，倍速、成绩和百分比不修改选择', () => {
    const messages = [user('u1', original), answer('a1')]
    const amend = '接着看 2.5 的那项，还是只看，别提交'
    const live = (messages: AgentChatMessage[], latest: string) => {
      const a = answer('live')
      a.run!.recoveredFrom = 'previous'
      return taskStateContext({ id: 's', title: '', browserId: 'b', createdAt: 1, updatedAt: 1,
        messages: [...messages, user('latest', latest), a] }, a.id)
    }
    const prompt = live(messages, amend)
    expect(prompt).toContain('本轮目标小节为 2.5')
    expect(prompt).not.toContain('2.4')
    const updated = [...messages, user('u2', amend), answer('a2')]
    const next = turnRecovery(updated, 'resume')
    const speed = '继续，1.5 倍速，目标 95.5 分，已完成 40.9%'
    rememberBrowserTaskIntent('s', speed, next.goalHistory)
    expect(memory()).toEqual(['homework', '大学英语', ['2.5']])
    expect(live(updated, speed)).toContain('本轮目标小节为 2.5')
    expect(live(updated, '继续看整门课')).not.toContain('本轮目标小节')
    expect(recoveryPrompt(turnRecovery(updated, 'replace'), updated)).not.toContain('2.5')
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
