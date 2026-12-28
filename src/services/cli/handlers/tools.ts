import type { CliHandlerGroup } from '../contracts'
import { isWebsiteRuntimeToolName } from '../../agent/websiteRuntime/protocol'
import { webUrl } from '../values'

export const toolHandlers = {
  'tools.list': async p => {
    const { cliToolCatalog } = await import('../catalog')
    return (await cliToolCatalog(p.url ? webUrl(p.url) : '')).filter(tool => !['browser_package_read', 'browser_package_act'].includes(tool.function.name))
  },
  'tools.run': async (p, context) => (await import('../tools')).startCliTool(p, context),
  'tools.result': async p => {
    const store = await import('../../agent/chatStore'); await store.chatStoreReady
    const session = store.liveSession(p.id)
    const message = p.messageId !== undefined ? session?.messages.find(row => row.id === p.messageId && row.role === 'assistant') : session?.messages.filter(row => row.role === 'assistant').at(-1)
    if (!session || !message) throw new Error('工具任务或消息不存在')
    if (p.stepId !== undefined) {
      // agent.status shows a short preview. Read only the stored, redacted
      // result for the exact observation, never re-execute or guess a step.
      const matches = message.steps.filter(step => step.id === p.stepId)
      const [step] = matches
      const proof = step?.receipt
      if (!p.messageId || !p.stepId || session.id !== p.id || message.status !== 'done'
        || matches.length !== 1 || step.kind !== 'tool' || step.status !== 'done' || !isWebsiteRuntimeToolName(step.name)
        || !proof?.ok || !proof.observed || !proof.read_only || proof.authentication_only || proof.denied
        || proof.workflowPending || proof.result?.challenge || proof.result?.loginRequired || proof.result?.status === 'pending'
        || proof.observation_id !== p.stepId || !session.browserId || proof.observed_browser_id !== session.browserId
        || !proof.repository?.sha256 || !step.result) throw new Error('没有匹配的站点只读回执')
      let result
      try { result = JSON.parse(step.result) } catch { throw new Error('站点回执格式不完整') }
      if (result?.truncated || result?.sensitive || result?.protectedSnapshot || result?.read_only !== true
        || result.ok !== true || result.observed !== true || result.authentication_only || result.denied
        || result.challenge || result.loginRequired || result.resultUncertain || result.error
        || result?.observation_id !== p.stepId || result.observed_browser_id !== session.browserId
        || result.repository?.sha256 !== proof.repository.sha256) throw new Error('站点回执不完整或已变化')
      return { id: session.id, messageId: message.id, stepId: step.id, name: step.name, status: step.status, result }
    }
    const raw = message.kind === 'tool' ? message.steps[0]?.result || '' : message.content
    let result: unknown = raw
    try { result = JSON.parse(raw) } catch { /* Plain text tool result. */ }
    return { id: session.id, messageId: message.id, status: message.status, result, error: message.error }
  },
} satisfies CliHandlerGroup<'tools'>
