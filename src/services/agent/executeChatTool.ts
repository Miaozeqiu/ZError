import { fileImportToolHandlers } from './toolHandlers/fileImport'
import { ImportResultUnavailableError } from './questionImport'
import { synthesizeSpeech } from './toolHandlers/speech'
import { generateImage } from './toolHandlers/image'
import { SUBAGENTS_ENABLED, SUBAGENT_DISABLED_HINT } from './subagent/enabled'
import { protectCredentials } from './credentialTools'
import { redactObject } from '../security/secretRedaction'
/** 对话工具分发。刷课走 browserTools，校园/题库/练习走 toolHandlers。 */
import { isModelStopped, type ModelToolCall } from '../model/runner'
import { executeBrowserTool } from './browserTools'
import { applyBrowserTodo } from './browserTodo'
import { campusToolHandlers } from './toolHandlers/campus'
import { folderToolHandlers } from './toolHandlers/folder'
import { quizToolHandlers } from './toolHandlers/quiz'
import { studyToolHandlers } from './toolHandlers/study'
import { searchToolHandlers } from './toolHandlers/search'
import { parseToolArgs, parseToolObject } from './toolArgs'
import type { ChatToolContext, ChatToolHandler } from './toolContext'
import { isWebsiteRuntimeToolName } from './websiteRuntime/protocol'
import { getAgentPolicy } from './agentPolicy'
import { campusWriteDenial } from './campusPolicy'
import { requestAgentApproval } from './agentApproval'
import { noteFailAttempt, shouldBlockRepeatFail } from './failGate'
import { loginRetryHint, priorActionReceipts } from './taskCompletion'
import { accountControl, observeAccountPage, webOrigin } from './logoutObservation'
import { goalTextFrom, taskGoalMessages } from './taskGoals'
import { clickExclusion, excludedControls } from './clickExclusion'
import { listCachedPageRefs } from '../browser/engine/refs'
import { cachedPageSnap } from '../browser/engine/pageSnap'
import { collectFinishEvidence, judgeFinish } from './finishGate'
import { withBrowserAutomation } from '../browser/control'
import { reviewSiteLearning, siteSkillReadIndex } from './siteLearningReview'
import { websitePrimaryHost } from './websiteIdentity'
import { resolveWebsiteSkillTarget } from './websiteSkillTarget'
import { canonicalSkillToolName } from './skillToolNames'
import { WEBSITE_REPOSITORY_READ_ONLY, websiteRepositoryTarget } from './websiteRepositoryTarget'
import { experienceHostForPage, websiteRepositoryHosts } from './websiteRepository'

const approveSkillChange = async (
  ctx: ChatToolContext,
  title: string,
  detail: string,
) => {
  const policy = getAgentPolicy()
  const mode = policy.writeSkills
  if (mode === 'allow') return { ok: true as const }
  if (mode === 'deny') {
    return {
      ok: false as const,
      result: JSON.stringify({
        ok: false, error: '当前策略禁止写入 Skill 文件',
        denied: true,
      }),
    }
  }
  const allow = await requestAgentApproval({
    sessionId: ctx.parentSessionId || ctx.sessionId,
    kind: 'write_skill',
    title,
    detail,
    signal: ctx.abort,
  })
  ctx.abort.throwIfAborted()
  if (allow && getAgentPolicy().writeSkills !== 'deny') return { ok: true as const }
  return {
    ok: false as const,
    result: JSON.stringify({ ok:false, error: '用户拒绝了这次操作', denied: true }),
  }
}

const CHAT_TOOL_HANDLERS: Record<string, ChatToolHandler> = {
  generate_image: generateImage,
  synthesize_speech: synthesizeSpeech,
  ...folderToolHandlers,
  ...fileImportToolHandlers,
  ...campusToolHandlers,
  ...quizToolHandlers,
  ...studyToolHandlers,
  ...searchToolHandlers,
}

const waitWithAbort = (signal: AbortSignal) => (ms: number) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) {
    reject(new DOMException('已停止', 'AbortError'))
    return
  }
  const timer = window.setTimeout(() => {
    signal.removeEventListener('abort', onAbort)
    resolve()
  }, ms)
  const onAbort = () => {
    window.clearTimeout(timer)
    reject(new DOMException('已停止', 'AbortError'))
  }
  signal.addEventListener('abort', onAbort, { once: true })
})

const siteLearnHost = async (ctx: ChatToolContext) => {
  const id = ctx.browserId()
  if (!id) return ''
  const { peekAppBrowserUrl } = await import('../browser/appBrowser')
  const url = peekAppBrowserUrl(id)
  return experienceHostForPage(url).catch(() => websitePrimaryHost(url))
}

export const executeChatTool = async (input: {
  call: ModelToolCall
  ctx: ChatToolContext
}): Promise<string> => {
  const { call, ctx } = input
  if (ctx.abort.aborted) throw new DOMException('已停止', 'AbortError')
  const aliased = canonicalSkillToolName(call.name)
  if (aliased !== call.name) {
    return executeChatTool({ call: { ...call, name: aliased }, ctx })
  }
  const denied = campusWriteDenial(call.name)
  if (denied) return JSON.stringify({ ok: false, denied: true, error: denied })
  const args = parseToolObject(call.arguments || '{}')
  if (!args) return JSON.stringify({
    ok: false, reason: 'invalid_arguments', dispatched: false,
    error: '工具参数不是合法 JSON 对象，本次调用未执行。请按工具定义修正。',
  })
  if (call.name === 'install_website_repository') {
    const { installWebsiteRepositoryTool } = await import('./websiteInstallTool')
    return installWebsiteRepositoryTool(args, ctx)
  }
  if (call.name === 'search_conversation_history' || call.name === 'read_conversation_history') {
    const { liveSession } = await import('./chatStore')
    const { conversationHistory } = await import('./conversationHistory')
    const { redactNative } = await import('../security/secureStore')
    const session = liveSession(ctx.sessionId)
    // Redact the whole source before slicing, otherwise a page boundary could
    // split a credential into fragments that no longer match the redactor.
    const safeSession = session ? await redactNative(redactObject(session)) : undefined
    return JSON.stringify(safeSession
      ? conversationHistory(safeSession, call.name === 'search_conversation_history' ? 'search' : 'read', args)
      : { ok: false, error: '当前对话不存在' })
  }
  let browserId = ctx.browserId()
  if (call.name === 'browser_workflows') {
    const { websiteWorkflowTool } = await import('./websiteRuntime/workflowTool')
    return websiteWorkflowTool(args, ctx)
  }
  if (call.name.startsWith('browser_') && ctx.ensureBrowser) {
    try {
      browserId = await ctx.ensureBrowser()
      if (ctx.abort.aborted) throw new DOMException('已停止', 'AbortError')
    } catch (error) {
      if (ctx.abort.aborted) throw error
      return JSON.stringify({ ok: false, error: `浏览器打开失败：${error instanceof Error ? error.message : String(error)}` })
    }
  }

  if (browserId && (call.name === 'browser_request_credentials' || (call.name === 'browser_type' && args.secret_ref)
    || isWebsiteRuntimeToolName(call.name))) {
    const { liveSession } = await import('./chatStore')
    const session = liveSession(ctx.sessionId)
    const current = session?.messages.find(message => message.id === ctx.assistantId)
    if (current && args.read_only !== true) {
      const { peekAppBrowserUrl } = await import('../browser/appBrowser')
      const hint = loginRetryHint({ steps: current.steps, prior: priorActionReceipts(session, ctx.assistantId),
        browserId, url: peekAppBrowserUrl(browserId) }, call.name)
      if (hint) return JSON.stringify({ ok: false, dispatched: false, reason: 'verification_required', error: hint })
    }
  }

  if (isWebsiteRuntimeToolName(call.name)) {
    const { executeInstalledWebsiteTool } = await import('./websiteRuntime/installedTool')
    return executeInstalledWebsiteTool(call.name, args, ctx, browserId)
  }

  if (call.name === 'protect_credentials') return protectCredentials({ call, args, ctx })

  if (call.name === 'browser_package_read' || call.name === 'browser_package_act') {
    const { executeWebsiteHostTool } = await import('./websiteRuntime/hostTools')
    if (call.name === 'browser_package_act' && args.action === 'click') {
      const { liveSession } = await import('./chatStore')
      const goal = taskGoalMessages(liveSession(ctx.parentSessionId || ctx.sessionId)?.messages || [], ctx.parentAssistantId || ctx.assistantId)
      return executeWebsiteHostTool(call.name, args, ctx, browserId, clickExclusion(goal))
    }
    return executeWebsiteHostTool(call.name, args, ctx, browserId)
  }

  if (call.name === 'list_agent_skills') {
    const { listAgentSkillsForAgent } = await import('./agentSkills')
    return JSON.stringify(await listAgentSkillsForAgent())
  }

  if (call.name === 'set_website_icon') {
    const { websiteIconTool } = await import('./websiteIconTool')
    return websiteIconTool({ call, args, ctx })
  }

  if (call.name === 'read_agent_skill') {
    const { readAgentSkillContent } = await import('./agentSkills')
    const id = String(args.skill_id || '').trim()
    const content = await readAgentSkillContent(id)
    if (!content) {
      const hostHint = /[./]/.test(id) || /^(zjooc|zhihuishu|chaoxing)$/i.test(id)
        ? '站点步骤在 site-learn。下一步：read_agent_skill_file(skill_id=site-learn, path=sites/<主网站域名>/SKILL.md)。'
        : undefined
      return JSON.stringify({
        error: `Skill "${id}" 不存在或未启用`,
        hint: hostHint,
      })
    }
    return JSON.stringify(content)
  }

  if (call.name === 'read_agent_skill_file') {
    const { placeSiteLearnPath, readAgentSkillFileContent, listSkillFiles, skillSurfaceFiles } = await import('./agentSkills')
    if (!String(args.path ?? '').trim()) {
      const id = String(args.skill_id || '').trim()
      const files = skillSurfaceFiles(await listSkillFiles(id))
      if (!files.length) return JSON.stringify({ ok: false, error: '未找到可读取的 Skill 文件' })
      return JSON.stringify({ ok: true, id, files, hint: '这是文件索引。需要原文时使用 skill_id 和 files 中的完整 path。' })
    }
    const target = resolveWebsiteSkillTarget(String(args.skill_id || '').trim(), String(args.path || '').trim())
    const id = target.skillId
    let path = target.path
    if (id === 'site-learn') {
      const host = path.startsWith('references/') ? '' : await siteLearnHost(ctx)
      const placed = placeSiteLearnPath(path, host)
      if (placed.error) return JSON.stringify({ error: placed.error, path: placed.path })
      path = placed.path
    }
    let content
    try {
      content = await readAgentSkillFileContent(id, path)
    } catch (error) {
      return JSON.stringify({ ok: false, id, path, error: `读取文件失败：${error instanceof Error ? error.message : String(error)}` })
    }
    if (!content) {
      const repository = websiteRepositoryTarget(id, path)
      if (repository) {
        return JSON.stringify({ ok: false, id, path, error: '当前网站经验来源没有该文件。', write_scope: 'read_only', hint: WEBSITE_REPOSITORY_READ_ONLY })
      }
      if (id === 'site-learn' && /^sites\/[^/]+\/SKILL\.md$/.test(path)) {
        return JSON.stringify({
          ok: true, id, path, exists: false, content: '', write_scope: 'website_files',
          hint: '本站暂无经验文件，可直接完成网页任务。仅用户要求记录网站经验时才在此创建，写入成功后可声明 updated。不能声明 covered。',
        })
      }
      return JSON.stringify({
        id, path,
        error: `Skill "${id}" 的文件 "${path}" 还不存在`,
        hint: id === 'site-learn'
          ? '站点步骤在 sites/<主机>/SKILL.md。普通网页任务可直接用快照操作。'
          : undefined,
      })
    }
    return JSON.stringify({ ...content, exists: true })
  }

  if (call.name === 'write_agent_skill_file') {
    const requestedId = String(args.skill_id || '').trim()
    const { isSkillEditable } = await import('./agentSkills')
    if (!isSkillEditable(requestedId)) return JSON.stringify({ error: '此 Skill 为只读或不存在，不能修改', id: requestedId })
    const target = resolveWebsiteSkillTarget(requestedId, String(args.path || '').trim())
    const id = target.skillId
    let path = target.path
    if (id === 'site-learn') {
      const { placeSiteLearnPath } = await import('./agentSkills')
      const placed = placeSiteLearnPath(path, await siteLearnHost(ctx))
      if (placed.error) return JSON.stringify({ ok: false, error: placed.error, path: placed.path })
      path = placed.path
    }
    await websiteRepositoryHosts()
    const { skillFileWriteError } = await import('./agentSkills')
    const writeError = skillFileWriteError(id, path)
    if (writeError) return JSON.stringify({ error: writeError, id, path })
    const repository = websiteRepositoryTarget(id, path)
    if (repository && repository.path !== 'SKILL.md') {
      return JSON.stringify({ ok: false, id, path, error: WEBSITE_REPOSITORY_READ_ONLY })
    }
    const { siteGraphWriteBlocked } = await import('../browser/siteGraphSave')
    const blocked = siteGraphWriteBlocked(path)
    if (blocked) return JSON.stringify({ ok: false, error: blocked })
    if ((id === 'site-learn' && /^sites\/[^/]+\/SKILL\.md$/.test(path)) || (id === 'chaoxing' && path === 'SKILL.md')) {
      const { liveSession } = await import('./chatStore')
      const steps = liveSession(ctx.sessionId)?.messages.find(message => message.id === ctx.assistantId)?.steps || []
      if (siteSkillReadIndex(steps, id === 'chaoxing' ? 'sites/chaoxing.com/SKILL.md' : path) < 0) {
        return JSON.stringify({ error: '先用 read_agent_skill_file 读取本站原文，再按返回的编辑范围合并增量。', id, path })
      }
      const { readAgentSkillFileContent } = await import('./agentSkills')
      const original = await readAgentSkillFileContent(id, path)
      const originalText = repository
        ? (args.base_version && args.base_version === original?.repository_version ? original.local_experience : undefined)
        : original?.content
      if (originalText?.trim() === String(args.content ?? '').trim()) {
        return JSON.stringify({ ok: true, id, path, unchanged: true, hint: '内容与已有文件一致，无需写入或申请授权；收尾使用 covered。' })
      }
    }
    if (repository && !String(args.base_version || '').trim()) return JSON.stringify({ ok: false, id, path,
      error: '请读取本站 SKILL.md 的 local_experience，并将 repository_version 填入 base_version；现有经验已保留。' })
    const approved = await approveSkillChange(
      ctx,
      repository ? '保存网站本地经验' : '写入 Skill 文件',
      `${id} / ${path || 'SKILL.md'}`,
    )
    if (!approved.ok) return JSON.stringify({ ...parseToolArgs(approved.result), id, path })
    const { writeAgentSkillFileContent } = await import('./agentSkills')
    const text = String(redactObject(args.content ?? ''))
    const written = repository
      ? await writeAgentSkillFileContent(id, path, text, String(args.base_version))
      : await writeAgentSkillFileContent(id, path, text)
    const operation = repository || id === 'site-learn' ? 'save_local_experience' : 'write_skill_file'
    return JSON.stringify({ ...written, id, path, operation })
  }

  if (call.name === 'reset_agent_skill_file') {
    const { resetAgentSkillFile, isSkillEditable } = await import('./agentSkills')
    const {skillId, path} = resolveWebsiteSkillTarget(String(args.skill_id || '').trim(), String(args.path || '').trim() || 'SKILL.md')
    await websiteRepositoryHosts()
    if (websiteRepositoryTarget(skillId, path)) return JSON.stringify({ ok: false, error: WEBSITE_REPOSITORY_READ_ONLY })
    if (!isSkillEditable(skillId)) return JSON.stringify({ ok: false, error: '此 Skill 为只读或不存在，不能恢复' })
    const approved = await approveSkillChange(ctx, '重置 Skill 文件', skillId + ' / ' + path + '，将清除本地修改。')
    if (!approved.ok) return approved.result
    return JSON.stringify(await resetAgentSkillFile(skillId, path))
  }

  if (browserId && call.name === 'browser_site_graph') {
    const { applySiteGraphPatch, findLiveSite } = await import('../browser/siteGraphCore')
    const { isOnlineSiteGraph, persistSiteGraph, presentSiteGraphPatch } = await import('../browser/siteGraphSave')
    await websiteRepositoryHosts()
    const state = await import('../browser/appBrowser').then((mod) => mod.getBrowserState(browserId).catch(() => null))
    const url = String(state?.url || '')
    const action = String(args.action || '').trim()
    if (!['get','list'].includes(action)) {
      const siteId = String(args.siteId || '').trim()
      const site = findLiveSite(siteId, url)
      const host = String(args.host || (action === 'upsert_site' && siteId) || site?.host || websitePrimaryHost(url))
      if ((site && (action !== 'upsert_site' || siteId) && isOnlineSiteGraph(site)) || isOnlineSiteGraph({id: siteId, host})) {
        return JSON.stringify({ok: false, error: '在线仓库或自定义 HTTP 接口中的图谱为只读'})
      }
      const previous = JSON.stringify(site)
      const approved = await approveSkillChange(ctx, '修改网站图谱', [host, action, args.id || args.label].filter(Boolean).join(' / '))
      if (!approved.ok) return approved.result
      if (ctx.browserId() !== browserId || JSON.stringify(findLiveSite(siteId, url)) !== previous) {
        return JSON.stringify({ok: false, denied: true, error: '确认期间站点或图谱已变化，请重新读取'})
      }
    }
    const result = applySiteGraphPatch(args, { url, readonlySite: isOnlineSiteGraph })
    let saved: { skillId: string; path: string } | undefined
    let saveError = ''
    if (result.ok && result.persist && result.site) {
      try {
        saved = await persistSiteGraph(result.site)
      } catch (error) {
        saveError = error instanceof Error ? error.message : String(error || '保存失败')
      }
    }
    return JSON.stringify(presentSiteGraphPatch(result, {
      action,
      saved,
      saveError: saveError || undefined,
    }))
  }

  if (browserId && call.name === 'browser_todo') {
    const current = ctx.getTodos?.() || []
    const result = applyBrowserTodo(current, args)
    if (result.ok) ctx.setTodos?.(result.todos)
    return JSON.stringify(result)
  }

  if (browserId && call.name === 'browser_task') {
    if (!SUBAGENTS_ENABLED) {
      return JSON.stringify({ ok: false, error: SUBAGENT_DISABLED_HINT })
    }
    const { runBrowserTask } = await import('./subagent/task')
    return runBrowserTask({
      args,
      ctx,
      parentStepId: ctx.parentStepId || call.id,
    })
  }

  if (browserId && call.name.startsWith('browser_')) {
    try {
      const gateSession = ctx.parentSessionId || ctx.sessionId
      const { liveSession } = await import('./chatStore')
      const session = liveSession(ctx.sessionId)
      const current = session?.messages.find(message => message.id === ctx.assistantId)
      const currentSteps = current?.steps || []
      const inputs = taskGoalMessages(session?.messages || [], ctx.assistantId)
      const goalText = goalTextFrom(inputs)
      const excluded = clickExclusion(ctx.parentSessionId && ctx.parentAssistantId
        ? taskGoalMessages(liveSession(ctx.parentSessionId)?.messages || [], ctx.parentAssistantId) : inputs)
      if (call.name === 'browser_finish') {
        const evidence = await collectFinishEvidence(browserId, gateSession, {
          todos: ctx.getTodos?.() || [],
          role: ctx.role || 'parent',
          steps: currentSteps,
          prior: priorActionReceipts(session, ctx.assistantId),
          observationId: args.observation_id ?? (args.completion && typeof args.completion === 'object'
            && 'observation_id' in args.completion ? args.completion.observation_id : undefined),
          reportOnly: args.report_only === true,
          goalText,
        })
        const judged = judgeFinish(String(args.status || ''), String(args.summary || ''), evidence)
        if (!judged.ok) return JSON.stringify({ ok: false, finished: false, error: 'error' in judged ? judged.error : '还不能收工' })
        let learning
        if (args.learning && judged.status === 'done' && (!ctx.role || ctx.role === 'parent')) {
          learning = reviewSiteLearning({ url: evidence.url || '', steps: currentSteps,
            learning: args.learning, writePolicy: getAgentPolicy().writeSkills })
          if (!learning.ok) learning = { decision: 'deferred', reason: learning.error }
        }
        if (judged.status !== 'watching') {
          const { stopWatchFor } = await import('./chatWatch')
          stopWatchFor(browserId)
        }
        return JSON.stringify({ ok: true, finished: judged.status !== 'watching', status: judged.status, summary: judged.summary, learning,
          ...(judged.status === 'done' && evidence.reportOnly && (evidence.progressRead || evidence.signedOutRead || evidence.accessRead) ? { report_only: true } : {}),
          ...(judged.status === 'watching' ? { awaitingVideo: true, taskComplete: false } : {}) })
      }
      const blocked = shouldBlockRepeatFail(gateSession, call.name, args)
      if (blocked.block) {
        return JSON.stringify({ ok: false, dispatched: false, error: blocked.hint, failGate: true })
      }
      const click = call.name === 'browser_click' || call.name === 'browser_click_text'
      const hover = call.name === 'browser_hover'
      const refs = click || hover ? listCachedPageRefs(browserId) : []
      const control = refs.length ? accountControl(call.name, args, refs) : undefined
      const origin = control ? webOrigin(cachedPageSnap(browserId)?.url) : ''
      const execute = () => executeBrowserTool({
        name: call.name,
        excluded,
        args,
        browserId,
        sessionId: gateSession,
        signal: ctx.abort,
        wait: waitWithAbort(ctx.abort),
        onNavigation: ctx.onBrowserNavigation,
        currentBrowser: ctx.browserId,
        role: ctx.role,
        jobId: ctx.jobId,
      })
      let raw = ctx.browserEpoch == null ? await execute() : await withBrowserAutomation(browserId, ctx.browserEpoch, execute)
      if (raw.includes('BROWSER_USER_CONTROL')) {
        return JSON.stringify({ ok: false, userTakeover: true, requiresRefresh: true, hint: '用户已接管浏览器，本次自动操作已中断。交还后先重新读取页面。' })
      }
      let ok = true
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        ok = parsed.ok !== false && !parsed.error
        if (call.name === 'browser_get_page' && ok && !parsed.empty && !parsed.snapshotStale && typeof parsed.snapshot === 'string' && parsed.snapshot.trim()) {
          if (excluded && excludedControls(excluded, listCachedPageRefs(browserId)).blocked) {
            parsed.hint = ['页面含有用户明确排除的操作。仅查看所需信息，不要触发被排除的控件。', parsed.hint].filter(Boolean).join(' ')
            raw = JSON.stringify(parsed)
          }
          const accountOrigin = webOrigin(parsed.url)
          if (accountOrigin) {
            const accountGoal = args.account_goal === 'logout' || args.account_goal === 'login_then_logout' ? args.account_goal : undefined
            raw = JSON.stringify({ ...parsed, accountOrigin, accountGoal,
              accountPage: observeAccountPage(parsed.snapshot, true, parsed.loginInput === true) })
          }
        }
        if (ok && origin && parsed.dispatched !== false && !parsed.denied && !parsed.resultUncertain
          && (hover && control?.menu || click && control?.logout && (!args.button || args.button === 'left'))) {
          raw = JSON.stringify({ ...parsed, accountAction: hover
            ? { kind: 'account_hover', origin, browserId, locator: control?.locator }
            : { kind: 'logout', origin, browserId } })
        }
      } catch {
        ok = !/^\s*\{/.test(raw)
      }
      // 主动导航与被动浏览分开：用户委托打开网站时，可重新安装此前卸载的官方经验。
      // 统一入口覆盖各浏览器后端；等校验与注册完成后，下一轮工具目录才会包含站点能力。
      if (ok && call.name === 'browser_navigate' && ctx.role !== 'explore') {
        const result = parseToolArgs(raw)
        if (typeof result.url === 'string') {
          const { prepareWebsiteTaskExperience } = await import('./websiteTaskExperience')
          const experience = await prepareWebsiteTaskExperience(result.url, ctx.abort)
          if (experience) raw = JSON.stringify({ ...result, website_experience: experience })
        }
      }
      noteFailAttempt(gateSession, call.name, args, ok)
      try {
        if (call.name !== 'browser_wait' && call.name !== 'browser_get_state') {
          const { noteBrowserToolResult } = await import('./agentLessons')
          const { peekAppBrowserUrl } = await import('../browser/appBrowser')
          noteBrowserToolResult(peekAppBrowserUrl(browserId), call.name, raw)
        }
      } catch {
        // 教训记失败不影响工具结果
      }
      return raw
    } catch (error) {
      if (ctx.abort.aborted || isModelStopped(error)) throw error
      if (String(error).includes('BROWSER_USER_CONTROL')) {
        return JSON.stringify({ ok: false, userTakeover: true, requiresRefresh: true, hint: '用户已接管浏览器；交还后先重新读取页面，不要重试旧操作。' })
      }
      return JSON.stringify({ error: error instanceof Error ? error.message : String(error) })
    }
  }

  const handler = CHAT_TOOL_HANDLERS[call.name]
  if (!handler) return JSON.stringify({ error: `未知动作 ${call.name}` })
  try {
    return await handler({ call, args, ctx })
  } catch (error) {
    if (call.name === 'save_questions' && error instanceof ImportResultUnavailableError) {
      return JSON.stringify({ ok: false, dispatched: false, reason: 'unavailable_import', error: error.message })
    }
    throw error
  }
}
