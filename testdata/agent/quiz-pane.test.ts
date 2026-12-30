// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import AgentQuizBlock from '../../src/components/agent/AgentQuizBlock.vue'
import AgentQuizHeading from '../../src/views/agentChat/AgentQuizHeading.vue'
import { gradeQuiz, type QuizCard } from '../../src/utils/question/quizPractice'
import { quizCardsFor } from '../../src/views/agentChat/threadDisplay'
import type { ImportTaskStep } from '../../src/services/app/importTasks'

vi.mock('../../src/services/app/database', () => ({ databaseService: {} }))
vi.mock('../../src/services/agent/chat', () => ({ isFileAttachment: vi.fn(), isImageAttachment: vi.fn() }))

const choice: QuizCard = {
  uid: 'one', question: '选择正确项', question_type: '单选', options: 'A. 甲\nB. 乙', answer: 'B', explanation: '乙的解析',
}
const multi: QuizCard = {
  uid: 'two', question: '选择所有正确项', question_type: '多选', options: 'A. 甲\nB. 乙\nC. 丙', answer: 'AC',
}
const fill: QuizCard = {
  uid: 'three', question: '补充完整', question_type: '填空', options: '', answer: '参考文字',
}

let app: App
let root: HTMLDivElement
let step = 0
function mount(cards: QuizCard[], mode: 'browse' | 'practice' = 'browse') {
  const onAttempt = vi.fn()
  const onQuoteOption = vi.fn()
  root = document.createElement('div')
  document.body.append(root)
  const stepId = 'panel-test-' + ++step
  app = createApp({ render: () => h(AgentQuizBlock, {
    cards, stepId, mode, layout: 'pane', onAttempt, onQuoteOption,
  }) })
  app.mount(root)
  return { onAttempt, onQuoteOption }
}
const button = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!
const click = async (selector: string) => {
  button(selector).click()
  await nextTick()
}
const jump = async (index: number, question: string) => {
  await click('.quiz-jump')
  await click(`.quiz-number:nth-child(${index + 1})`)
  await vi.waitFor(() => expect(root.querySelector('.quiz-stem')?.textContent).toBe(question))
}
const press = async (key: string) => {
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  await nextTick()
}
const series = (count: number) => Array.from({ length: count }, (_, i) => ({
  ...choice, uid: 'q-' + i, question: '题目 ' + (i + 1),
}))

afterEach(() => {
  app?.unmount()
  root?.remove()
})

describe('右侧试卷面板', () => {
  it('完整保留题名内的分隔符，把作业类型和同名来源放到第二行', () => {
    const onClose = vi.fn()
    root = document.createElement('div')
    app = createApp({ render: () => h(AgentQuizHeading, {
      title: '【作业】第一章 · 补充练习', source: '在浙学 · 2024 级 · #45', stat: '15 题', mode: 'browse', onClose,
    }) })
    app.mount(root)
    expect(root.querySelector('strong')?.textContent).toBe('第一章 · 补充练习')
    expect(root.querySelector('.heading-source')?.textContent).toBe('作业 · 在浙学 · 2024 级 · #45')
    expect(root.querySelector('.heading-stat')?.textContent).toBe('15 题')
    button('[aria-label="关闭题目"]').click()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('浏览时引用不作答，隐藏答案后跳题不泄露标记、解析或填空题答案', async () => {
    const { onAttempt, onQuoteOption } = mount([choice, multi, fill])
    expect(root.querySelector('.quiz-type')?.textContent).toBe('单选题')
    expect(root.querySelector('.quiz-option.correct .quiz-opt-key')?.textContent).toBe('B')
    expect(root.querySelector('.quiz-explain')?.textContent).toContain('乙的解析')
    expect(button('.quiz-nav-btn:first-of-type').disabled).toBe(true)
    await click('.quiz-option-quote')
    expect(onQuoteOption).toHaveBeenCalledWith(expect.objectContaining({ key: 'A', text: '甲' }))
    await click('.quiz-answer-toggle')
    expect(root.querySelector('.quiz-verdict, .quiz-explain, .correct')).toBeNull()
    await jump(1, multi.question)
    expect(root.querySelector('.quiz-verdict, .correct')).toBeNull()
    await click('.quiz-answer-toggle')
    expect(root.querySelectorAll('[aria-label="正确答案"]')).toHaveLength(2)
    await click('.quiz-answer-toggle')
    await jump(2, fill.question)
    expect(root.textContent).not.toContain(fill.answer)
    expect(button('.quiz-nav-btn:last-of-type').disabled).toBe(true)
    await click('.quiz-answer-toggle')
    expect(root.querySelector('.quiz-fill-answer')?.textContent).toContain(fill.answer)
    expect(onAttempt).not.toHaveBeenCalled()
  })

  it('一题且暂无答案时不展示无效按钮', () => {
    mount([{ ...choice, answer: '', explanation: undefined }])
    expect(root.textContent).toContain('暂无答案')
    expect(root.querySelector('.quiz-nav, .quiz-answer-toggle, .correct')).toBeNull()
  })

  it('练习保留题位状态，多选只在提交后标出选错和漏选的项', async () => {
    const { onAttempt } = mount([multi, choice], 'practice')
    expect(button('.quiz-jump').getAttribute('aria-label')).toContain('当前第 1 题')
    expect(root.querySelector('.quiz-answer-toggle')).toBeNull()
    await click('.quiz-option-row:nth-child(2) .quiz-option')
    expect(button('.quiz-option-row:nth-child(2) .quiz-option').getAttribute('aria-pressed')).toBe('true')
    expect(root.querySelector('.quiz-verdict')).toBeNull()
    await click('.quiz-submit')
    expect(root.querySelectorAll('.quiz-option.correct')).toHaveLength(2)
    expect(root.querySelector('.quiz-option.wrong .quiz-opt-key')?.textContent).toBe('B')
    expect(onAttempt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ correct: false }))
    await click('.quiz-jump')
    expect(button('.quiz-number[aria-current]').getAttribute('aria-label')).toBe('第 1 题，回答错误')
    expect(button('.quiz-number.pending').getAttribute('aria-label')).toBe('第 2 题，未答')
  })

  it('从历史记录恢复浏览题时，第 11 题以后的已保存题目仍能跳转，组卷练习仍限十题', async () => {
    const step: ImportTaskStep = {
      name: 'list_campus_questions', id: 'restore-paper', kind: 'tool', label: '试卷', startedAt: 1,
      status: 'done', preview: series(40),
    }
    const cards = quizCardsFor(step)
    expect(cards).toHaveLength(40)
    expect(quizCardsFor({ ...step, name: 'present_quiz' })).toHaveLength(10)
    mount(cards)
    await jump(39, '题目 40')
    expect(button('.quiz-nav-btn:last-of-type').disabled).toBe(true)
  })

  it('点题面收起题号卡、跳题和切回都不提交作答，未提交的多选项保留', async () => {
    const { onAttempt } = mount([multi, choice], 'practice')
    await click('.quiz-option-row:first-child .quiz-option')
    await click('.quiz-jump')
    await click('.quiz-sheet-layer')
    expect(button('.quiz-jump').getAttribute('aria-expanded')).toBe('false')
    await jump(1, choice.question)
    await jump(0, multi.question)
    expect(button('.quiz-option-row:first-child .quiz-option').getAttribute('aria-pressed')).toBe('true')
    expect(onAttempt).not.toHaveBeenCalled()
  })

  it('十五道题共用题号面板，方向键只移动焦点，Esc 取消，选中后回到触发按钮', async () => {
    mount(series(15))
    expect(root.querySelector('select, .quiz-sheet')).toBeNull()
    await click('.quiz-jump')
    expect(root.querySelectorAll('.quiz-number')).toHaveLength(15)
    expect(root.querySelector('form, .quiz-number.correct, .quiz-number.wrong')).toBeNull()
    await press('ArrowDown')
    await press('ArrowRight')
    expect(document.activeElement).toBe(button('.quiz-number:nth-child(7)'))
    expect(button('.quiz-number[aria-current]').textContent?.trim()).toBe('1')
    await press('Escape')
    expect(document.activeElement).toBe(button('.quiz-jump'))
    expect(button('.quiz-jump').getAttribute('aria-expanded')).toBe('false')
    await jump(11, '题目 12')
    expect(document.activeElement).toBe(button('.quiz-jump'))
    await click('.quiz-jump')
    expect(document.activeElement).toBe(button('.quiz-number:nth-child(12)'))
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(button('.quiz-jump').getAttribute('aria-expanded')).toBe('false')
  })

  it('长试卷支持数字跳转，拒绝空白、越界和非整数字符', async () => {
    mount(series(101))
    await click('.quiz-jump')
    await press('End')
    expect(document.activeElement).toBe(button('.quiz-number:nth-child(101)'))
    await press('Home')
    expect(document.activeElement).toBe(button('.quiz-number:first-child'))
    await press('9')
    const input = root.querySelector('input')!
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('9')
    for (const value of ['', '0', '102', '1.5', '1e2', '9x']) {
      input.value = value
      input.dispatchEvent(new Event('input'))
      await nextTick()
      expect(button('form button').disabled).toBe(true)
    }
    input.value = '99'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    await click('form button')
    await vi.waitFor(() => expect(root.querySelector('.quiz-stem')?.textContent).toBe('题目 99'))
  })

  it('填空按完整文本核对，不把空白和部分匹配当作答对', async () => {
    const { onAttempt } = mount([fill], 'practice')
    const input = root.querySelector('input')!
    input.value = ' 参考文字 '
    input.dispatchEvent(new Event('input'))
    await nextTick()
    await click('.quiz-submit')
    expect(root.querySelector('.quiz-result')?.textContent).toContain('回答正确')
    expect(onAttempt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ correct: true }))
    expect(gradeQuiz(['参考'], fill.answer, '填空')).toBe(false)
    expect(gradeQuiz([''], '', '填空')).toBe(false)
    expect(gradeQuiz(['参考文字'], '其他文字', '填空')).toBe(false)
  })
})
