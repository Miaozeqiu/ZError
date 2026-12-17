import { callProtocol } from '../../browser/protocol'
import { getAgentPolicy } from '../agentPolicy'
import { requestAgentApproval } from '../agentApproval'

type Dialog = { id: string; kind: string; origin: string; message: string; defaultText?: string }
type Download = { id: string; status: string }

export async function currentBrowserDialog(id: string) {
  const data = await callProtocol(id, 'dialog_status')
  return (data.dialog || null) as Dialog | null
}

export async function handleBrowserEvents(input: {
  name: string; args: Record<string, unknown>; browserId: string; sessionId: string; signal?: AbortSignal; wait: (ms: number) => Promise<void>,
}) {
  const { name, args, browserId, sessionId, signal, wait } = input
  if (name === 'browser_downloads') {
    const id = String(args.download_id || '')
    const deadline = Date.now() + Math.max(0, Math.min(60, Number(args.wait_seconds) || 0)) * 1000
    for (;;) {
      const report = await callProtocol(browserId, 'download_status')
      const rows = (report.downloads || []) as Download[]
      const download = id ? rows.find(row => row.id === id) : rows[0]
      if (download?.status && download.status !== 'in_progress' || Date.now() >= deadline) {
        if (id && !download) return { ok: false, reason: 'not_found', error: '当前标签没有此下载记录' }
        return { ...report, ...(download ? { download, completed: download.status === 'completed' } : {}) }
      }
      await wait(Math.min(500, Math.max(1, deadline - Date.now())))
    }
  }

  const dialog = await currentBrowserDialog(browserId)
  if (args.action === 'get') return { ok: true, dialog }
  if (!dialog || dialog.id !== args.dialog_id) return { ok: false, reason: 'invalid', dialog, error: '请先读取当前对话框的 ID' }
  if (!['accept', 'dismiss'].includes(String(args.action))) return { ok: false, reason: 'invalid', error: '请选择确定或取消' }
  const accept = args.action === 'accept'
  const text = args.text == null && accept && dialog.kind === 'prompt' ? dialog.defaultText || '' : String(args.text ?? '')
  if (text && (!accept || dialog.kind !== 'prompt')) return { ok: false, reason: 'invalid', error: '只有确认网页输入框时才可填写文字' }
  if (accept && dialog.kind !== 'alert' && getAgentPolicy().submit === 'ask') {
    const approved = await requestAgentApproval({ sessionId, signal, kind: 'submit', title: '确认网页对话框',
      detail: [dialog.origin, dialog.message, ...(dialog.kind === 'prompt' ? [`填写「${text}」`] : [])].join('\n') })
    if (!approved) return { ok: false, denied: true, reason: 'invalid', error: '用户取消了确认，可关闭网页对话框' }
  }
  signal?.throwIfAborted()
  return callProtocol(browserId, 'dialog_answer', { dialogId: dialog.id, accept, text })
}
