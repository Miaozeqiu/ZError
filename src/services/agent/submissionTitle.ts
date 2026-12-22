// 只把已知动作放入确认标题。其他网页文字留在下方的控件详情里。
export function submissionTitle(label: string) {
  const action = label.replace(/\s+/g, '')
  if (/^(?:建课|新建课程|创建课程|加入课程|加入班级|交卷|提交(?:作业|试卷|答卷|答案|测验|考试|练习))$/.test(action)) {
    return `确认${action}？`
  }
  return '确认本次网页操作？'
}
