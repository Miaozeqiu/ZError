import { analyzeBrowserScript } from './core/scriptEffect'

export type BrowserEvalPolicy = 'full' | 'read' | 'deny'

export const inspectEvalScript = (script: string, policy: BrowserEvalPolicy): string | null => {
  if (typeof script !== 'string' || !script.trim()) return '缺少 script'
  if (script.length > 20_000) return '脚本过长（上限 20000 字）'
  if (policy === 'deny') return '当前是播放页。请用快照中的 ref 选择页签和播放控件。'
  const analysis = analyzeBrowserScript(script)
  if (analysis.issue === 'syntax') return '脚本语法无法解析，未执行。请检查表达式或重新读取页面。'
  if (analysis.issue === 'navigation') return '跳转请用 browser_navigate 或点击页面链接。eval 不能修改 location 或 iframe.src。'
  if (analysis.issue === 'frame') {
    return '脚本未执行。请用 browser_get_page 定位子框，将该框的 frameId 和 loaderId 传给 browser_eval，直接读取该框的 document。禁止通过 iframe.contentDocument 或 contentWindow 跨框读取。'
  }
  if (policy === 'read' && !analysis.readOnly) {
    return '当前脚本须为只读表达式。请直接查询 DOM 属性或使用 browser_get_page。点击或播放请用 browser_click。'
  }
  return null
}
