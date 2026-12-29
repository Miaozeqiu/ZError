import { describe, expect, it } from 'vitest'
import {
  buildUrlOptionMapForMode,
  buildUrlQuestionPromptParts,
  classifyUrlQuestionMode,
  countCompletionBlanks,
  normalizeCompletionAnswer,
  resolveUrlAnswer,
} from '../../src/utils/answer/urlQuestion'

describe('countCompletionBlanks', () => {
  it('统计下划线空', () => {
    expect(countCompletionBlanks('中国的首都是____，最大的城市是____。')).toBe(2)
  })

  it('统计全角/半角括号空', () => {
    expect(countCompletionBlanks('（ ）和（  ）')).toBe(2)
    expect(countCompletionBlanks('( ) and ( )')).toBe(2)
  })

  it('没有空时返回 0', () => {
    expect(countCompletionBlanks('请简述牛顿第一定律。')).toBe(0)
  })
})

describe('normalizeCompletionAnswer', () => {
  const twoBlanks = '中国的首都是____，最大的城市是____。'

  it('多空答案用逗号分隔时转成 ###', () => {
    expect(normalizeCompletionAnswer('北京，上海', twoBlanks)).toBe('北京###上海')
  })

  it('多空答案用分号分隔时转成 ###', () => {
    expect(normalizeCompletionAnswer('北京；上海', twoBlanks)).toBe('北京###上海')
  })

  it('分号与逗号混用也能按空数拆开', () => {
    expect(
      normalizeCompletionAnswer('北京；上海，广州', '____；____；____')
    ).toBe('北京###上海###广州')
  })

  it('已有 ### 时只做去空格整理', () => {
    expect(normalizeCompletionAnswer(' 北京 ### 上海 ', twoBlanks)).toBe('北京###上海')
  })

  it('单空答案里的逗号保持原样', () => {
    expect(normalizeCompletionAnswer('北京，上海', '首都是____。')).toBe('北京，上海')
  })

  it('分隔段数与空数不一致时不拆，避免误断', () => {
    expect(normalizeCompletionAnswer('A，B，C', twoBlanks)).toBe('A，B，C')
  })

  it('纯数字千分位不会被逗号拆开', () => {
    expect(normalizeCompletionAnswer('1,000', twoBlanks)).toBe('1,000')
  })
})

describe('resolveUrlAnswer open 模式', () => {
  it('从 ANSWER 行取答案并按题干空数归一化分隔符', () => {
    const response = '推理过程……\nANSWER: 北京，上海'
    expect(resolveUrlAnswer(response, new Map(), 'open', '____，____')).toBe('北京###上海')
  })

  it('单空题目不改写答案', () => {
    const response = 'ANSWER: 北京，上海'
    expect(resolveUrlAnswer(response, new Map(), 'open', '首都是____')).toBe('北京，上海')
  })
})

describe('resolveUrlAnswer 选择题回归', () => {
  it('多选字母仍映射为选项正文并用 ### 连接', () => {
    const options = 'A. 键盘\nB. 显示器\nC. 鼠标'
    const optionMap = buildUrlOptionMapForMode('multiple', options)
    expect(resolveUrlAnswer('ANSWER: A C', optionMap, 'multiple')).toBe('键盘###鼠标')
  })
})

describe('图片题小数选项（#70）', () => {
  it('样本 1205 在提示词和答案中都保留完整小数', () => {
    const title = '设随机变量X与Y相互独立且服从参数为2的泊松分布，又令 [图片1] 则 [图片2] ( )'
    const options = '0.6\n1.2\n1.8\n2.4'
    const mode = classifyUrlQuestionMode('single', options)
    const map = buildUrlOptionMapForMode(mode, options)
    const { optionsText } = buildUrlQuestionPromptParts(mode, options, map, 'single')
    expect(optionsText.trim()).toBe('选项：\n1. 0.6\n2. 1.2\n3. 1.8\n4. 2.4')
    expect(resolveUrlAnswer('ANSWER: 1', map, mode, title)).toBe('0.6')
    expect(resolveUrlAnswer('ANSWER: D', map, mode, title)).toBe('2.4')
  })

  it.each([
    ['数字标号', '1. 0.6\n2. 1.2'],
    ['字母标号', 'A.0.6\nB.1.2'],
    ['全角点标号', '1． 0.6\n2． 1.2'],
    ['顿号标号', '1、0.6\n2、1.2'],
    ['独占一行的标号', '1.\n0.6\n2.\n1.2'],
  ])('保留%s之后的小数正文', (_, options) => {
    expect(classifyUrlQuestionMode('', options)).toBe('single')
    const map = buildUrlOptionMapForMode('multiple', options)
    expect(resolveUrlAnswer('ANSWER: 1 2', map, 'multiple')).toBe('0.6###1.2')
  })

  it.each([
    ['小数与整数', '0.6\n4\n7\n9'],
    ['全角小数点', '0．6\n1．2\n1．8\n2．4'],
    ['小数与其他选项', '1.25 kg\n2\n3.5 kg\n以上都不是'],
  ])('按行保留混排的%s，不据此推断题型', (_, options) => {
    const map = buildUrlOptionMapForMode('single', options)
    expect([...map.values()]).toEqual(options.split('\n'))
    expect(classifyUrlQuestionMode('', options)).toBe('open')
  })
})

describe('buildUrlQuestionPromptParts', () => {
  it('填空/简答规则要求多空用 ### 分隔', () => {
    const { answerRule } = buildUrlQuestionPromptParts('open', '', new Map(), '填空题')
    expect(answerRule).toContain('###')
  })
})


describe('completion answer position and numeric regressions', () => {
  it('keeps missing leading, middle and trailing answers in their original slots', () => {
    expect(normalizeCompletionAnswer('甲######丙', '____ ____ ____')).toBe('甲######丙')
    expect(normalizeCompletionAnswer('###乙###', '____ ____ ____')).toBe('###乙###')
    expect(normalizeCompletionAnswer('######', '____ ____ ____')).toBe('######')
    expect(normalizeCompletionAnswer('；乙', '____ ____')).toBe('###乙')
  })
  it('does not count thousands commas as extra answers in mixed separators', () => {
    expect(normalizeCompletionAnswer('1,000；甲', '____ ____ ____')).toBe('1,000；甲')
    expect(normalizeCompletionAnswer('1,000；甲，乙', '____ ____ ____')).toBe('1,000###甲###乙')
    expect(normalizeCompletionAnswer('-1,000', '____ ____')).toBe('-1,000')
    expect(normalizeCompletionAnswer('1,000，2,000', '____ ____')).toBe('1,000###2,000')
    expect(normalizeCompletionAnswer('-1,000.25；+2,000.50', '____ ____')).toBe('-1,000.25###+2,000.50')
  })
})
