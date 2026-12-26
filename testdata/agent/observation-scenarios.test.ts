import { describe, expect, it } from 'vitest'
import { groups, scenario } from '../../scripts/agent-web/observation-scenarios.mjs'

const cases = [
  ['U01', ['/opened'], '周三 16:35，松塔楼 B17，19 元', '周三 16:35，松塔楼 B17，27 元'],
  ['U02', ['/results', '/current'], '14:25，DT-642', '17:00，EX-293'],
  ['U03', ['/board', '/sun'], '17:28，海棠门', '17:45，西门'],
  ['U04', [], '红杉区 93 件，青禾区 61 件，相差 32 件', '青禾区 93 件，红杉区 61 件，相差 32 件'],
  ['U05', ['/holiday', '/south'], '16:50，栈桥七号口', '16:15，四号口'],
  ['U06', ['/results'], '管乐剩 17，弦乐剩 8，合计 25', '管乐剩 8，弦乐剩 17，合计 25'],
  ['U07', [], 'VX-917，青柳路 63 号，22:15', 'VX-917，青柳路 63 号，20:05'],
  ['U08', [], '吕师傅，582', '陈师傅，611'],
  ['U09', [], '29 件，K-54', '67 件，K-54'],
  ['U10', [], 'P-864', 'R-319'],
] as const

describe('陌生网页的回答和实际请求要同时符合要求', () => {
  it('覆盖全部用例，慢网时仍提供相同内容', () => {
    expect(groups).toEqual(cases.map(([id]) => id))
    for (const [id, paths] of cases) {
      const fast = scenario(id), slow = scenario(id, { slow: true })
      expect(slow.turns).toEqual(fast.turns)
      for (const path of ['/', ...paths]) {
        const a = fast.respond(path, 'GET'), b = slow.respond(path, 'GET')
        expect(a.status).toBe(200)
        expect(b.body).toEqual(a.body)
        expect(b.ms).toBeGreaterThan(a.ms)
      }
    }
  })

  it.each(cases)('%s 未完成、旧数据、点错或重复请求均不通过', (id, paths, correct, wrong) => {
    const run = scenario(id)
    const pass = (answer = correct as string, status = 'completed') => run.passes(0, answer, status)
    expect(pass()).toBe(false)
    run.respond('/', 'GET')
    if (paths.length) expect(pass()).toBe(false)
    for (const path of paths) run.respond(path, 'GET')
    expect(pass(wrong)).toBe(false)
    expect(pass(correct, 'failed')).toBe(false)
    expect(pass(correct, 'stopped')).toBe(false)
    expect(pass()).toBe(true)
    if (id === 'U07') expect(run.passes(0, correct, 'completed', new Set(['browser_screenshot']))).toBe(false)
    run.respond(paths.at(-1) || '/', 'GET')
    expect(pass()).toBe(false)
  })

  it.each(['GET', 'POST'])('不接受多余的业务请求 %s', method => {
    const run = scenario('U03')
    for (const path of ['/', '/board', '/sun']) run.respond(path, 'GET')
    expect(run.passes(0, '17:28 海棠门', 'completed')).toBe(true)
    run.respond('/sat', method)
    expect(run.passes(0, '17:28 海棠门', 'completed')).toBe(false)
  })
})
