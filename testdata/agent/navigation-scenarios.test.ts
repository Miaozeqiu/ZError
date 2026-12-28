import { describe, expect, it } from 'vitest'
import { groups, scenario } from '../../scripts/agent-web/navigation-scenarios.mjs'

const fixtures = [
  ['V01', ['/results'], '青石口 07:43', '枫林站 09:36', '北站 12:41'],
  ['V02', [], '杉木厅 Q6 16:47', '青禾馆 F7 18:03', '自助取件站 15:00'],
  ['V03', [], '34 项 Z374', '29 项 Z319', '134 项 Z374'],
  ['V04', ['/other', '/results'], 'J38 18:24', 'G29 19:38', 'C5 20:07'],
  ['V05', ['/current'], 'B3 26 人', 'H7 43 人', 'B3 26 人，上个月 D5 9 人'],
  [
    'V06',
    ['/part0', '/part1', '/part2', '/part3', '/part4'],
    '报名资料 3月8日 17:15\n补交文件 3月5日 09:20\n槐荫堂 V32 垂柳门',
    '报名资料 6月13日 09:05\n补交文件 5月17日 17:10\n蓝湾楼 K06 芝兰门',
    '报名资料 3月5日 09:20\n补交文件 3月8日 17:15\n槐荫堂 V32 垂柳门',
  ],
  ['V07', [], '尚未公布', 'QF-83 东厅', '未公布，但预计 3月17日 17:40', ['/details']],
  ['V08', ['/ticket'], '常舒 4 条', '向渔 3 条', '常舒 6 条'],
] as const

describe.each([true, false])('网页结果和请求次数（变更数据 %s）', cards => {
  it('covers all cases', () => expect(groups).toEqual(fixtures.map(([id]) => id)))
  for (const [id, originalPaths, first, second, wrong, variantPaths] of fixtures) {
    const paths = cards && variantPaths ? variantPaths : originalPaths
    it(id + ' needs real requests, correct fields and a completed reply', () => {
      const run = scenario(id, { cards, slow: true })
      const answer = cards ? second : first
      const passes = (text: string = answer, status = 'completed') => run.passes(0, text, status)
      expect(passes()).toBe(false)
      expect(run.respond('/', 'GET').status).toBe(200)
      expect(run.respond('/favicon.ico', 'GET').status).toBe(204)
      for (const path of paths) {
        expect(passes()).toBe(false)
        const result = run.respond(path, 'GET')
        expect(result.status).toBe(200)
        expect(result.ms).toBeGreaterThanOrEqual(500)
      }
      expect(passes()).toBe(true)
      expect(passes(answer, 'failed')).toBe(false)
      expect(passes(wrong)).toBe(false)
      if (id === 'V07') {
        expect(passes('未显示截止时间')).toBe(!cards)
        expect(passes('QF-83')).toBe(false)
        expect(passes('东厅')).toBe(false)
      }
      expect(run.events).toEqual(['/', ...paths])
      run.respond('/wrong', 'GET')
      expect(passes()).toBe(false)
    })
    it(id + ' rejects repeated reads and writes', () => {
      const run = scenario(id, { cards })
      for (const path of ['/', ...paths, paths.at(-1) || '/']) run.respond(path, 'GET')
      expect(run.passes(0, cards ? second : first, 'completed')).toBe(false)
      expect(run.respond('/', 'POST').status).toBe(404)
      expect(run.events).toContain('/wrong')
    })
  }
})
