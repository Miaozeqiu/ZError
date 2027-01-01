import type { CliHandlerGroup } from '../contracts'
import { captureOpeningPage, pageUnavailable } from '../../agent/openingObservation'
import { browserControlRevision, userControlsBrowser } from '../../browser/control'
import { peekAppBrowserUrl } from '../../browser/appBrowser'
import { cliAttachment } from '../../agent/attachmentGrants'
import { requiredText } from '../values'
import { taskSnapshot, sessionBusy } from '../tasks'

async function storeReady() {
  const store = await import('../../agent/chatStore')
  await store.chatStoreReady
  return store
}
export const agentHandlers = {
  'agent.list': async () => (await storeReady()).chatSessions.value.map(session => taskSnapshot(session)),
  'agent.run': async (p, context) => {
    const store = await storeReady()
    const [{ modelConfigManager }, { sendChatMessage }, { redactNative }] = await Promise.all([
      import('../../model/configManager'), import('../../agent/chatLoop'), import('../../security/secureStore'),
    ])
    await modelConfigManager.ready; await context.assertActive()
    if (!modelConfigManager.getSelectedAgentModel()) throw new Error('请先使用 models select 选择 Agent 模型')
    const text = requiredText(p.text, 'text')
    const resumeFrom = p.resumeFrom === undefined ? undefined : requiredText(p.resumeFrom, 'resumeFrom')
    if (resumeFrom && !p.sessionId) throw new Error('恢复任务需要指定 sessionId')
    if (p.includePage === true && !p.sessionId) throw new Error('附加当前网页需要指定 sessionId')
    const session = p.sessionId !== undefined ? store.liveSession(requiredText(p.sessionId, 'sessionId')) : store.createChat({ activate: false })
    if (!session) throw new Error('对话不存在')
    if (sessionBusy(session) || store.chatAborts.has(session.id)) throw new Error('对话正在运行，请等待或先停止')
    const id = session.browserId
    const openingPage = p.includePage === true && id ? captureOpeningPage({
      id, url: peekAppBrowserUrl(id), revision: browserControlRevision(session.id), userControls: userControlsBrowser(session.id),
    }) : undefined
    if (p.includePage === true && !openingPage) throw new Error(pageUnavailable)
    const messageId = crypto.randomUUID()
    const execution = sendChatMessage(text, p.file ? [cliAttachment(p.file)] : undefined, { sessionId: session.id, assistantId: messageId, openingPage, resumeFrom })
    if (!session.messages.some(message => message.id === messageId)) {
      await execution
      throw new Error('任务未被接受，没有创建任务消息')
    }
    void execution.catch(async error => {
      const safeError = await redactNative(String(error)).catch(() => '任务失败，安全存储未解锁')
      store.patchMessage(session.id, messageId, { status: 'failed', error: safeError })
    })
    return { id: session.id, messageId, accepted: true }
  },
  'agent.status': async p => {
    const store = await storeReady()
    const session = store.liveSession(requiredText(p.id, 'id'))
    if (!session) throw new Error('对话不存在')
    const snapshot = taskSnapshot(session, p.messageId, true)
    const [{ pendingAgentApproval }, { chatLoginRequests, pendingWebsiteVerification }] = await Promise.all([import('../../agent/agentApproval'), import('../../agent/chatLogin')])
    const pending = pendingAgentApproval(session.id)
    const awaitingApproval = snapshot.busy && pending?.sessionId === session.id
    return { ...snapshot, awaitingApproval,
      ...(awaitingApproval && pending ? { approvalKind: pending.kind, submissionTrigger: pending.submissionTrigger } : {}),
      ...(awaitingApproval && pending?.websiteSubmission && pending.kind === 'submit' ? {
        submission: { approvalId: pending.id, title: pending.title, detail: pending.detail },
      } : {}),
      awaitingLogin: snapshot.busy && chatLoginRequests.has(session.id), awaitingVerification: snapshot.busy && pendingWebsiteVerification.has(session.id) }
  },
  'agent.confirm_submission': async (p, context) => {
    const store = await storeReady()
    const { pendingAgentApproval, resolveAgentApproval } = await import('../../agent/agentApproval')
    await context.assertActive()
    const session = store.liveSession(p.id)
    const pending = pendingAgentApproval(p.id)
    if (p.confirm !== true || !session || session.id !== p.id || !taskSnapshot(session, p.messageId).busy
      || !pending?.websiteSubmission || pending.kind !== 'submit' || pending.sessionId !== p.id || pending.id !== p.approvalId) {
      throw new Error('当前任务没有匹配的网站提交确认，请重新核对任务状态')
    }
    resolveAgentApproval(session.id, pending.id, true)
    return { confirmed: true, messageId: p.messageId, approvalId: pending.id }
  },
  'agent.workflow_upgrade': async (p, context) => {
    const store = await storeReady()
    const [{ websiteCheckpoints }, { installedWebsiteRuntimeTool }, { verifyWebsiteRuntime }] = await Promise.all([
      import('../../agent/websiteRuntime/checkpoints'), import('../../agent/websiteRepository'),
      import('../../agent/websiteRuntime/protocol'),
    ])
    const id = requiredText(p.id, 'id')
    const workflowId = requiredText(p.workflowId, 'workflowId')
    const saved = (await websiteCheckpoints.list(id)).find(row => row.id === workflowId)
    if (!saved || saved.installed.revision !== requiredText(p.revision, 'revision')) throw new Error('检查点版本不匹配')
    const installed = installedWebsiteRuntimeTool(saved.name)
    if (!installed || installed.revision !== requiredText(p.targetRevision, 'targetRevision') || installed.revision === saved.installed.revision)
      throw new Error('请指定与原检查点不同的当前已安装版本')
    await verifyWebsiteRuntime(installed.runtime)
    await context.assertActive()
    await websiteCheckpoints.upgrade(saved, installed, () => {
      const session = store.liveSession(id)
      const latest = installedWebsiteRuntimeTool(saved.name)
      if (!session || session.parentId || session.browserId !== saved.browserId || sessionBusy(session) || store.chatAborts.has(id)
        || !latest || latest.authority !== installed.authority || latest.revision !== installed.revision ||
        latest.runtime.bundle.sha256 !== installed.runtime.bundle.sha256) throw new Error('对话正在运行或标签、版本已变化')
    }, p.enableOptions as string[] | undefined)
    return { workflowId, revision: installed.revision, host: installed.host, submission_labels: [] }
  },
  'agent.workflow_submissions': async (p, context) => {
    const store = await storeReady()
    const { websiteCheckpoints } = await import('../../agent/websiteRuntime/checkpoints')
    const { siteAccountsReady, siteAccountsState, siteAccountOf } = await import('../../agent/siteAccounts')
    const id = requiredText(p.id, 'id')
    const workflowId = requiredText(p.workflowId, 'workflowId')
    const revision = requiredText(p.revision, 'revision')
    const labels = [...new Set(p.labels.map(label => label.replace(/\s+/g, '')))]
    if (labels.some(label => !label)) throw new Error('按钮文字不能为空')
    const saved = (await websiteCheckpoints.list(id)).find(row => row.id === workflowId)
    if (!saved || saved.installed.revision !== revision) throw new Error('请核对当前对话的流程和版本')
    await siteAccountsReady
    await context.assertActive()
    const session = store.liveSession(id)
    if (!session || session.parentId || sessionBusy(session) || store.chatAborts.has(id)) throw new Error('仅可配置当前空闲主对话的流程')
    if (labels.length && (!siteAccountsState.ready || session.browserId !== saved.browserId)) throw new Error('请先核对网站账号和流程标签')
    const accountUpdatedAt = siteAccountOf(saved.installed.host)?.updatedAt ?? null
    await websiteCheckpoints.setSubmissions(id, workflowId, saved.browserId, revision, labels.length ? { accountUpdatedAt, labels } : null)
    return { workflowId, labels, host: saved.installed.host }
  },
  'agent.stop': async p => {
    const store = await storeReady()
    const session = store.liveSession(p.id)
    if (!session) throw new Error('对话不存在')
    const snapshot = taskSnapshot(session, p.messageId)
    if (!p.messageId || snapshot.busy) store.stopChat(session.id)
    return taskSnapshot(session, p.messageId)
  },
  'agent.remove': async p => {
    const store = await storeReady()
    if (!store.liveSession(p.id)) throw new Error('对话不存在')
    store.removeChat(p.id)
    return { removed: p.id }
  },
} satisfies CliHandlerGroup<'agent'>
