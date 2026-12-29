import type { ExtractedQuestion } from './import'

// Only accept complete, consecutively numbered exports. A mismatch anywhere must
// fall back to normal document reading, never a partial "successful" import.
export function numberedWordStart(paragraphs: string[]) {
  const first = paragraphs[0] || ''
  const start = first.startsWith('1、') ? 0 : 1
  if (start && (first.includes('\n') || /^\d+、/.test(first) || first.includes('答案：'))) return -1
  const block = paragraphs[start]
  return block?.startsWith('1、') && block.includes('\n答案：') ? start : -1
}

function parseBlock(block: string, index: number): ExtractedQuestion | undefined {
  const prefix = `${index}、`
  if (!block.startsWith(prefix) || block.includes('[图片未提取]')) return
  const content = block.slice(prefix.length)
  if (/^\d+、/m.test(content)) return
  const parts = content.split('\n答案：')
  if (parts.length !== 2) return
  const [rawAnswer] = parts[1]!.split('\n解析：', 1)
  const answer = rawAnswer!.trim().replace(/[;；]$/, '').trim()
  const [stem, ...choices] = parts[0]!.split(/\n(?=[A-Z][、.：:])/)
  const question = stem!.trim()
  if (!question || choices.length > 8) return
  const options: string[] = []
  for (const choice of choices) {
    const letter = String.fromCharCode(65 + options.length)
    const text = choice.slice(2).trim().replace(/\n+/g, ' ')
    if (choice[0] !== letter || !text) return
    options.push(letter + '. ' + text)
  }
  const optionText = options.join('\n')
  const judgment = answer === '正确' || answer === '错误'
  if (judgment) {
    if (options.length && optionText !== 'A. 正确\nB. 错误' && optionText !== 'A. 错误\nB. 正确') return
  } else {
    if (choices.length < 2 || !/^[A-Z]*$/.test(answer) || new Set(answer).size !== answer.length
      || [...answer].some(c => c.charCodeAt(0) - 65 >= choices.length)) return
  }
  return {
    question, options: optionText, answer,
    question_type: judgment ? '判断' : !answer ? '' : answer.length > 1 ? '多选' : '单选',
  }
}

export function parseNumberedWord(paragraphs: string[]) {
  const start = numberedWordStart(paragraphs)
  if (start < 0) return
  const questions: ExtractedQuestion[] = []
  let characters = 0
  for (let i = start; i < paragraphs.length; i++) {
    const block = paragraphs[i]!
    characters += block.length + 1
    if (characters > 2_000_000 || questions.length >= 20_000) return
    const item = parseBlock(block, questions.length + 1)
    if (!item) return
    questions.push(item)
  }
  return questions
}
