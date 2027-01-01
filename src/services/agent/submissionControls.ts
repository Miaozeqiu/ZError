import { isHomeworkDoUrl } from '../browser/abstractions'

type Target = { label: string; hint?: string; role?: string }

const submitText =
  /交卷|交作业|完成并提交|提交(?:作业|试卷|答卷|答案|测验|考试|练习)|确认提交|最终提交|结束考试|^(?:提交|立即提交|提交并结束|submit|handin|turnin|finish(?:test|quiz|exam))$|submit(?:homework|assignment|answers?|paper|exam|quiz)/i
export const homeworkPage = (url: string) => isHomeworkDoUrl(url) || /(?:homework|assignment|quiz|exam)(?:[/?#._-]|$)/i.test(url)
const ordinary =
  /^(?:[上下]一?[页题章节]|返回|取消|关闭|暂存|保存草稿|保存答案|已提交|未提交|登录|登陆|搜索|播放|继续学习|[A-Z][.、．:：]|[A-Z]$|\d+$)/i

function isAgreementControl(target: Target) {
  if (target.role === 'link' || target.role === 'a') return false
  const label = target.label.replace(/\s+/g, ' ')
  const agreement = /协议|条款|隐私政策|terms(?: of (?:service|use))?|privacy policy|(?:user|service) agreement/i
  const accepts = /^(?:请|勾选)?(?:我(?:们)?(?:已)?(?:阅读并(?:且)?|阅读且)?|已阅读并)?(?:同意|接受)|^(?:i\s+(?:(?:have\s+)?read\s+and\s+)?)?(?:agree|accept|consent)\b/i
  return agreement.test(label) && accepts.test(label)
}

// 包可把可能触发提交的按钮显式标为 submit。声明普通交互不能覆盖宿主发现的提交信号。
function needsSubmissionConfirmation(target: Target, url: string) {
  const homework = homeworkPage(url)
  const label = target.label.replace(/\s+/g, '')
  if (homework && /^(?:checkbox|radio|option)$/i.test(target.role || '')) return false
  if (submitText.test(label)) return true
  if (/^(?:登录|登陆|signin|login|搜索|search)$/i.test(label)) return false
  if (/submit|hand[-_]?in|turn[-_]?in|finish[-_]?(?:exam|quiz|test)/i.test(target.hint || '')) return true
  if (!homework) return false
  // Only the list's navigation button. Explicit submission effects and
  // submit-like hints still take precedence, even with a navigation label.
  if (/^(去作业|查看作业)$/.test(label) && target.role === 'button' && /\/(homework|assignments?)\/?$/i.test(url.split(/[?#]/)[0])) return false
  if (/^(?:checkbox|radio|option|textbox|tab|link|label)$/i.test(target.role || '') || ordinary.test(label)) return false
  return (
    !label || /^(?:确认|确定|完成|结束|上交|继续|ok|confirm|done|finish)$/i.test(label) || /button/i.test(target.role || '')
  )
}

export function controlEffects(target: Target, url: string, effect: unknown) {
  const submissionEvidence = { declared: effect === 'submit', target: needsSubmissionConfirmation(target, url) }
  return {
    agreement: effect === 'accept_terms' || isAgreementControl(target),
    submission: submissionEvidence.declared || submissionEvidence.target,
    submissionEvidence,
  }
}
