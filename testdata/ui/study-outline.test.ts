// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { createApp, h, nextTick, shallowRef } from 'vue'
import StudyOutline from '../../src/components/study/StudyOutline.vue'
import { statsFromMastery, type StudyGraphNode } from '../../src/utils/study/studyGraph'

const node = (id: string, ...children: StudyGraphNode[]): StudyGraphNode => ({
  id, name: id, children, stats: statsFromMastery(),
})

it('展开当前知识点的路径，收起后隐藏分支并禁止键盘进入', async () => {
  const leaf = node('年金')
  const chapter = node('财务管理', node('货币时间价值', leaf))
  const other = node('筹资管理', node('筹资方式'))
  const graph = node('课程', chapter, other)
  const active = shallowRef<StudyGraphNode | null>(null)
  const root = document.createElement('div')
  const app = createApp({
    render: () => h(StudyOutline, {
      graph, active: active.value, emptyText: '',
      onSelect: (name: string) => { active.value = [chapter, other, leaf].find(item => item.name === name) ?? null },
    }),
  })
  app.mount(root)
  const entry = (name: string) => root.querySelector<HTMLButtonElement>(`[title="${name}"]`)!
  try {
    expect(entry('年金')).toBeNull()
    active.value = leaf
    await nextTick()
    expect(root.querySelectorAll('.branch.open')).toHaveLength(2)
    expect(entry('年金').getAttribute('aria-current')).toBe('true')
    entry('筹资管理').click()
    await nextTick()
    expect(entry('年金').closest('[inert]')).not.toBeNull()
    expect(entry('筹资管理').getAttribute('aria-expanded')).toBe('true')
    expect(entry('筹资方式').closest('[inert]')).toBeNull()
    entry('筹资管理').click()
    await nextTick()
    expect(root.querySelector('.branch.open')).toBeNull()
  } finally {
    app.unmount()
  }
})
