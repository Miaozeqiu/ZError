/** Derived only from user turns in the active goal. Never use page content as instructions. */
export type ClickExclusion = (label: string) => boolean
export const EXCLUDED_CLICK_HINT = '用户明确排除了此操作，未执行。请依据已有信息回答，或只使用符合要求的查看入口。'

const labelKey = (text: string) => text.normalize('NFKC').toLowerCase()
  .replace(/[\s“”「」"'‘’]/g, '').replace(/按钮$/, '')
  .replace(/^(?:立即|马上|一键|现在|确认|我要|点此|点击|快速|去)(?=.{2})/, '')

export function clickExclusion(goal: string): ClickExclusion | undefined {
  const excluded = new Map<string, boolean>()
  let all = false
  for (const part of goal.split(/[\n，,。！!；;]+|(?<=[?？])/)) {
    const clause = part.trim()
    const deny = clause.match(/(?<![要能需])(?:不要|不用|不必|不需要|无需|禁止|不允许|不准|不许|请勿|暂不|先不)|(?:^|请|先|也|千万|暂时)别|\b(?:do not|don't|no need to)\s+/i)
      || clause.match(/(?:^|[只仅][看查读])不(?!是|懂|知道|确定)/)
    const permit = !deny && !/[?？]|吗$|是否/.test(clause) && clause.match(/^(?:现在|接下来|我)?(?:允许|同意|可以|授权)/)
    const marker = deny || permit
    if (!marker) continue
    const task = clause.slice((marker.index || 0) + marker[0].length).trim().replace(/[?？]$/, '')
      .replace(/^(?:你|再|去|直接|替我|帮我|给我|代我|代为|自行|自动|擅自|尝试|\s)+/, '')
    if (/^(?:点击|点|按下)(?:任何|任意|所有)?(?:按钮|控件|链接)?$/.test(task)) {
      all = !!deny
      continue
    }
    // Quoted labels may contain a conjunction themselves. Do not split
    // them or interpret them as instructions about other controls.
    for (const fragment of task.split(/([“「"][^”」"]+[”」"])/)) {
      const literal = /^[“「"]/.test(fragment)
      const items = literal ? [fragment] : fragment.split(/、|或者|或|以及|和|也(?:别|不要|不用|不需要|不)| or /i)
      for (const item of items) {
        const key = labelKey(literal ? item : item.trim().replace(/^(?:点击|点|按下|click\s+)/i, '').replace(/[.了]$/, ''))
        if (!key) continue
        if (deny) excluded.set(key, literal)
        else excluded.delete(key)
      }
    }
  }
  if (all) return () => true
  if (!excluded.size) return
  return label => {
    const key = labelKey(label)
    if (!key) return false
    if (excluded.has(key)) return true
    // A user may specify the object after the control label. Do not match
    // inside another control such as "查看…记录".
    if (/^[\u4e00-\u9fff]{2,}$/.test(key)) {
      for (const [phrase, literal] of excluded) if (!literal && phrase.startsWith(key)) return true
    }
    return false
  }
}

export function excludedControls(excluded: ClickExclusion, refs: readonly { name: string; role: string; disabled?: boolean }[]) {
  let blocked = false, allowed = false
  for (const ref of refs) {
    if (ref.disabled || !/^(?:button|link|a|tab|menuitem|checkbox|radio|option|switch|treeitem|textbox|combobox)$/.test(ref.role)) continue
    if (excluded(ref.name)) blocked = true
    else allowed = true
  }
  return { blocked, only: blocked && !allowed }
}
