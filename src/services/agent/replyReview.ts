import { createDeadlineReview } from '../model/pageDeadlines'
import type { ModelReplyReview } from '../model/runner'

/** Apply the same evidence check to visible text and explicit finish summaries.
 * Never rewrite parameters of an action or the source tool result. */
export function createWebReplyReview(task: string): ModelReplyReview {
  const review = createDeadlineReview(task)
  return {
    get active() { return review.active },
    observe: review.observe,
    stream: review.stream,
    check: review.check,
    checkArguments(name, raw) {
      if (name !== 'browser_finish') return raw
      let args
      try { args = JSON.parse(raw) } catch { return raw }
      if (typeof args?.summary !== 'string') return raw
      const summary = review.check(args.summary)
      return summary === args.summary ? raw : JSON.stringify({ ...args, summary })
    },
  }
}

export const imageUnavailableHint = (name: string) => name === 'browser_screenshot'
  ? '当前 Agent 模型不能看图，请用 browser_get_page 读结构。'
  : '当前 Agent 模型不能看图，请优先核对文本。只有图片时请切换支持视觉的 Agent 模型，不能猜测图片内容。'
