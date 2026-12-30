import type { CampusFolder } from '../app/campus'

export const campusPaperSource = (paper: Pick<CampusFolder, 'id' | 'tag_name' | 'year'>, showId = true) => [
  paper.tag_name, paper.year && paper.year + ' 级', showId && '#' + paper.id,
].filter(Boolean).join(' · ')

// 仅使用平台明确给出的类型前缀，普通标题中的“考试”等词不参与分类。
export const paperLabel = (name: string) => {
  const match = name.match(/^[【\[]\s*(作业|测验|考试|练习|试卷|测试|章节测验)\s*[】\]]\s*(.+)$/u)
  return { type: match?.[1] || '', title: match?.[2] || name }
}

export function paperTypeCounts(papers: ReadonlyArray<{ name: string }>) {
  const counts = new Map<string, number>()
  for (const paper of papers) {
    const { type } = paperLabel(paper.name)
    counts.set(type, (counts.get(type) ?? 0) + 1)
  }
  return [...counts].map(([type, count]) => ({ type, label: type || '未分类', count }))
    .sort((a, b) => b.count - a.count)
}
