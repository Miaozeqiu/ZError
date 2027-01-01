import { describe, expect, it } from 'vitest'
import { cachedPageSnap, clipSnapshot, findInSnapshot, observedPageRefs, PAGE_SNAP_FRESH_MS, invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

describe('page snapshot cache', () => {
  it('只复用本轮已观察到的控件，无控件正文不触发重复读取，跳过过期、受保护或跨标签的快照', () => {
    const id = 'text-only'
    const url = 'https://example.test/info'
    const fields = { url, snapshot: '- text "场次安排"', refs: [], title: '' }
    const read = () => observedPageRefs(id, url, { browserId: id, at: Date.now() })
    try {
      expect(read()).toBeNull()
      rememberPageSnap(id, fields)
      expect(read()).toEqual([])
      const observation = { browserId: id, at: Date.now() }
      expect(observedPageRefs(id, url)).toBeNull()
      expect(observedPageRefs(id, url + '/other', observation)).toBeNull()
      expect(observedPageRefs(id, url, { ...observation, browserId: 'other' })).toBeNull()
      expect(observedPageRefs(id, url, { ...observation, at: 0 })).toBeNull()
      cachedPageSnap(id)!.at -= PAGE_SNAP_FRESH_MS
      expect(read()).toBeNull()
      for (const state of [{ busy: true }, { snapshot: ' ' }, { httpStatus: 403 as const }, { sensitive: true },
        { loginInput: true }, { captcha: true }, { protectedSnapshot: true }]) {
        rememberPageSnap(id, { ...fields, ...state })
        expect(read()).toBeNull()
      }
      const locator = { by: 'css' as const, value: '#search' }
      const control = { id: 'e1', name: '搜索', role: 'textbox', locator, value: '私人搜索内容' }
      rememberPageSnap(id, { ...fields, refs: [control] })
      expect(read()).toEqual([{ id: 'e1', name: '搜索', role: 'textbox', locator }])
      expect(control.value).toBe('私人搜索内容')
    } finally { invalidatePageSnap(id) }
  })

  it('超过 80 行就截断', () => {
    const lines = Array.from({ length: 100 }, (_, index) => `- button "第${index}项" [ref=e${index + 1}]`)
    const clip = clipSnapshot(lines.join('\n'))
    expect(clip.truncated).toBe(true)
    expect(clip.text).toContain('省略了')
    expect(clip.text.split('\n').length).toBeLessThanOrEqual(80)
  })

  it('保留末尾的带日期记录和标题，不把时间标签当作额外任务，仍遵循行数上限', () => {
    const lines = Array.from({ length: 36 }, (_, i) => `- link "导航${i}" [ref=e${i + 1}]`)
    for (let n = 1; n <= 26; n++) {
      if (n % 2) lines.push(`- heading "第${n}组"`)
      lines.push(`- button "${n}作业 截止时间：2025/12/07 23:00" [ref=e${100 + n}]`,
        `- button "展开详情" [ref=e${200 + n}]`)
    }
    lines.push('- button "截止时间：2025/12/07 23:00" [ref=e300]')
    const clip = clipSnapshot(lines.join('\n'))
    expect(clip).toMatchObject({ truncated: true, completeDates: 26 })
    expect(clip.text.split('\n')).toHaveLength(80)
    expect(clip.text).toContain('26作业 截止时间：2025/12/07 23:00')
    expect(clip.text).toContain('第25组')
    expect(clip.text.indexOf('第25组')).toBeLessThan(clip.text.indexOf('26作业'))
    expect(clipSnapshot(lines.join('\n'), 20).completeDates).toBeUndefined()
  })

  it('video 行排在目录和页脚前面', () => {
    const lines = [
      ...Array.from({ length: 90 }, (_, index) => `- link "页脚${index}" [ref=e${index}]`),
      '- video "概述" playing 0:07/17:18 [ref=e90]',
      '- treeitem "概述" [ref=e91] [done]',
    ]
    const clip = clipSnapshot(lines.join('\n'), 5)
    const kept = clip.text.split('\n')
    expect(kept[0]).toMatch(/^- video /)
    expect(kept.some((line) => line.includes('[done]'))).toBe(true)
  })

  it('按文案搜出 ref 和前后文', () => {
    const snapshot = [
      '# frame[0] https://example.com/list',
      '- button "上一页" [ref=e1]',
      '- link "高等数学" [ref=e2]',
      '- button "进入学习" [ref=e3]',
      '- button "下一页" [ref=e4]',
    ].join('\n')
    const found = findInSnapshot(snapshot, '进入学习')
    expect(found.hits).toHaveLength(1)
    expect(found.hits[0].ref).toBe('e3')
    expect(found.hits[0].context).toContain('高等数学')
    expect(found.hits[0].context).toContain('下一页')
  })

  it('数字查询不误命中控件编号，合查标注没出现的字段，仍可显式查 ref', () => {
    const banner = '- button "开通会员" [ref=e13]'
    const text = [banner, '- button "第12项 截止时间：2025/12/07" [ref=e113]'].join('\n')
    expect(findInSnapshot(text, '13').hits).toHaveLength(0)
    const result = findInSnapshot(text, '13|知识图谱|期末|截止时间', true)
    expect(result.hits.map(hit => hit.line)).toEqual([2])
    expect(result.unmatchedInSnapshot).toEqual(['13', '知识图谱', '期末'])
    expect(findInSnapshot(text, 'e13').hits[0].ref).toBe('e13')
    expect(findInSnapshot(text, 'ref=e13', true).hits[0].ref).toBe('e13')
    expect(findInSnapshot(text + '\n- button "第13项" [ref=e30]', '13').hits[0].ref).toBe('e30')
  })

  it('同页合查保留每个词的首个匹配，按页面顺序去重，最多八行', () => {
    const rows = Array.from({ length: 15 }, (_, i) => `- text "日期 ${i}"`)
    rows.push('- link "负责人 A" [ref=e19]', '- text "截止日期 12 月"')
    const text = rows.join('\n')
    const { hits } = findInSnapshot(text, '截止|日期|负责人|负责人|缺项', true)
    expect(hits.map(h => h.line)).toEqual([1, 2, 3, 4, 5, 6, 16, 17])
    expect(hits[6]).toMatchObject({ ref: 'e19', context: expect.stringContaining('截止日期') })
    expect(findInSnapshot(text, '日期|负责人').hits).toHaveLength(0)
    expect(findInSnapshot(text, '日期|^负责人', true).hits.map(h => h.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('表格较长时保留按钮，并保留行与 frame 标题的对应关系', () => {
    const clip = clipSnapshot(['- row "主表 3 上海"', '- iframe "收货明细" [frame=0]',
      '  - row "明细 3 湖州"', '  - button "返回" [ref=e5]', '- iframe "附录" [frame=1]',
      '  - row "附录 3 南京"'].join('\n'), 6)
    expect(clip.text).toContain('主表 3 上海"\n- iframe "收货明细" [frame=0]\n  - row "明细 3 湖州"')
    expect(clip.text).toContain('button "返回" [ref=e5]\n- iframe "附录"')
    expect(clip.text).not.toContain('treeitem')
  })
})
