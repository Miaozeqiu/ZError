import { describe, expect, it, vi } from 'vitest'
import { runtimeBinding, runtimeFixture } from './fixtures/websiteRuntime'
import { isReadOnlyReviewGoal, reviewEvidence, reviewObservationId } from '../../src/services/agent/observationReview'
import { projectToolResult } from '../../src/services/model/toolResultProjection'
import { toolReceipt } from '../../src/services/agent/core/receipt'
import { canReviewFinalReply, currentTaskFinish } from '../../src/services/agent/taskCompletion'
import type { ImportTaskStep } from '../../src/services/app/importTasks'

vi.mock('../../src/services/agent/websiteRepository', () => ({
  installedWebsiteRuntimeTool: (name: string) => name === 'browser_site_academy__read_catalog'
    ? { ...runtimeBinding(), tool: { ...runtimeFixture().tools[0], commands: ['document.query', 'document.click'] } }
    : name === 'browser_site_academy__login' ? { ...runtimeBinding(), tool: { name:'login', commands:['credentials.fill','document.click'] } }
    : name === 'browser_site_academy__inspect' ? { ...runtimeBinding(), tool: { commands: ['document.query'] } } : undefined,
}))

const goal = '本次只做只读复核，不答题、不点击选项、不提交，不进入其他章节。读取当前已提交结果页，核对题号与 ID。'
const now = 1_000_000
const url = 'https://example.com/studentstudy'
const read = (patch = {}): ImportTaskStep => ({ id: 'page', name: 'browser_get_page', kind: 'tool', label: '读取页面', status: 'done', startedAt: now,
  result: JSON.stringify({ ok: true, url, observation_id: 'page', observed_browser_id: 'b1', observed_at: now, ...patch }) })
const tool = (name: string, status: ImportTaskStep['status'] = 'done'): ImportTaskStep => ({
  id: name, name, kind: 'tool', label: name, status, startedAt: now,
})

describe('read-only review completion', () => {
  it.each(['browser_click', 'browser_click_text'])('同标签的 %s 未证实只读，重读只能确认页面内容，不能证明点击效果', name => {
    const review = (steps: ImportTaskStep[]) => reviewEvidence('只看页面，核对当前记录', steps, 'b1', url)
    const click = { ...tool(name), result: JSON.stringify({ ok: true, url, navigated: false, domChanged: false }) }
    const snapshot = { snapshot: '当前记录', observed_at: Date.now(), ok: undefined }
    expect(review([read(snapshot), click]).unattestedClickRead).toBeUndefined()
    for (const patch of [{ observed_browser_id: 'else' }, { observed_at: now }, { url: 'https://other.example/' },
      { snapshot: '' }, { snapshotStale: true }, { busy: true }, { resultUncertain: true }, { denied: true }]) {
      expect(review([click, read({ ...snapshot, ...patch })]).unattestedClickRead).toBeUndefined()
    }
    const rejected = tool('browser_finish', 'failed')
    const observed = review([click, rejected, read(snapshot), rejected, read(snapshot)])
    expect(observed).toMatchObject({ reviewRequested: true, unattestedClickRead: true, reviewObservationId: undefined })
    expect(observed.unattestedPopupRead).toBeUndefined()
    expect(review([{ ...click, result: '{"ok":true,"dispatched":false}' }, read(snapshot)]).unattestedClickRead).toBeUndefined()
    expect(review([read(snapshot)]).reviewObservationId).toBe('page')
  })

  it('脚本卡片换页后已经读到详情时不提示无限重读，且不把任意点击当成只读证明', () => {
    const click = { ...tool('browser_click'), result: JSON.stringify({ ok: true, tabChanged: true }) }
    const review = (steps: ImportTaskStep[]) => reviewEvidence('只看网站并核对开课时间', steps, 'b1', url)
    expect(review([click]).unattestedPopupRead).toBeUndefined()
    for (const patch of [{ observed_browser_id: 'other' }, { url: 'https://example.org/' }, { observed_at: now }, { requiresRefresh: true }]) {
      expect(review([click, read({ observed_at: Date.now(), ...patch })]).unattestedPopupRead).toBeUndefined()
    }
    const evidence = review([click, read({ observed_at: Date.now() })])
    expect(evidence.reviewObservationId).toBeUndefined()
    expect(evidence.unattestedPopupRead).toBe(true)
    const raw = { ok: undefined, snapshot: '公开详情', url: url + '#intro', observed_at: Date.now() }
    expect(review([click, read(raw)])).toMatchObject({ unattestedPopupRead: true, reviewObservationId: undefined })
    for (const rejected of [{ ok: false }, { snapshot: '' }, { loading: true }, { denied: true }, { pendingOperations: [{}] }]) {
      expect(review([click, read({ ...raw, ...rejected })]).unattestedPopupRead).toBeUndefined()
    }
  })
  it('读取超时或定位未投递后必须重新取得证据，未知结果和拒绝不能跳过', () => {
    const failed = (name: string, patch: object) => ({
      ...tool(name, 'failed'), result: JSON.stringify({ ok: false, ...patch }),
    })
    const verify = (rows: ImportTaskStep[]) => reviewObservationId(goal, rows, 'b1', url, now)
    const timeout = failed('browser_get_page', { recovery: { code: 'network' } })
    const stale = failed('browser_find', { reason: 'stale', snapshotStale: true, snapshotTimeout: 'evaluation', requiresRefresh: true })
    const wait = failed('browser_wait', { reason: 'timeout' })
    const miss = failed('browser_click', { dispatched: false, reason: 'not_found' })
    for (const step of [timeout, wait, miss, stale]) {
      expect(verify([read(), step])).toBeUndefined()
      expect(verify([step, read()])).toBe('page')
    }
    expect(verify([timeout, timeout, stale, read()])).toBe('page')
    expect(verify([timeout, timeout, stale, read({ observed_browser_id: 'another' })])).toBeUndefined()
    for (const flag of ['denied', 'tabChanged', 'userTakeover', 'captcha', 'resultUncertain', 'dispatched']) {
      const rejected = failed('browser_find', { reason: 'stale', snapshotStale: true, snapshotTimeout: 'queue', requiresRefresh: true, [flag]: true })
      expect(verify([rejected, read()])).toBeUndefined()
    }
    for (const step of [
      { ...wait, arguments: '{"fn":"document.body.click()"}' },
      failed('browser_get_page', { reason: 'timeout', denied: true }),
      failed('browser_find', { reason: 'stale', requiresRefresh: true }),
      failed('browser_find', { reason: 'stale', snapshotStale: true, requiresRefresh: true, snapshotTimeout: 'unknown' }),
      failed('browser_click', { reason: 'not_found' }),
      failed('browser_click', { reason: 'not_found', dispatched: false, resultUncertain: true }),
      failed('browser_type', { reason: 'not_found', dispatched: false }),
    ]) expect(verify([step, read()])).toBeUndefined()
  })
  it('允许核实过的普通链接进入同源新标签，必须重新读取详情和来源页', () => {
    const text = '看第二份详情，再告诉我原列表未处理的数量。只看本站。'
    const click = { ...tool('browser_click'), result: JSON.stringify({ ok: true, tabChanged: true,
      popupNavigation: { from: 'b1', to: 'b2', call: 'browser_click' } }) }
    const detail = { ...read({ observed_browser_id: 'b2', observation_id: 'detail', url: url + '/detail' }), id: 'detail' }
    const back = { ...tool('browser_select_tab'), result: JSON.stringify({ ok: true, browser_id: 'b1' }) }
    const steps = [click, detail, back, read()]
    const verify = (rows: ImportTaskStep[], user = text) => reviewObservationId(user, rows, 'b1', url, now)
    expect(verify(steps)).toBe('page')
    expect(canReviewFinalReply({ steps: steps as any, todos: [], browserId: 'b1', goalText: text, url,
      reviewRequested: true, reviewObservationId: verify(steps) })).toBe(true)
    expect(verify(steps, goal)).toBeUndefined()
    expect(verify([click, back, read()])).toBeUndefined()
    expect(verify([click, detail, back])).toBeUndefined()
    expect(verify([{ ...click, id: 'other' }, detail, back, read()])).toBeUndefined()
    expect(verify([click, detail, back, read({ busy: true })])).toBeUndefined()
    expect(verify([click, read({ observed_browser_id: 'b3' }), back, read()])).toBeUndefined()
    expect(verify([click, detail, back, read({ snapshotStale: true })])).toBeUndefined()
  })
  const request = '帮我看下课程里那份作业，四道题之前填的答案还在吗？只读核对，不改动、不暂存、不提交。'
  const nav = { ...tool('browser_navigate'), result: JSON.stringify({ ok: true, url: 'https://academy.example/' }) }
  const name = 'browser_site_academy__read_catalog'
  const binding = runtimeBinding()
  const repository = { id: binding.siteId, revision: binding.revision, sha256: binding.runtime.bundle.sha256 }
  const site = (id: string, override = {}): ImportTaskStep => ({ ...tool(name), id,
    result: JSON.stringify({ ok: true, repository, observed: true, read_only: false, navigation_only: true,
      observation_id: id, observed_browser_id: 'b1', observed_at: now, ...override }) })
  const list = site('list', { observed_browser_id: 'original' })
  const opened = site('open', { observed: false, observation_id: undefined, observed_browser_id: undefined, observed_at: undefined })
  const answers = site('answers', { navigation_only: undefined, read_only: true })
  const verify = (steps: ImportTaskStep[], text = request) => reviewObservationId(text, steps, 'b1', url, now)

  it('核对作业可以先在原标签选课、再到新标签读题，收尾不依赖特定用词', () => {
    for (const text of [request, request.replace('只读核对', '只核对'), '从列表打开作业，只读核对，不填写、保存或提交。']) {
      expect(isReadOnlyReviewGoal(text)).toBe(true)
      expect(verify([tool('read_agent_skill'), nav, list, opened, answers], text)).toBe('answers')
      expect(verify([nav, site('read-in-place')], text)).toBe('read-in-place')
    }
    expect(reviewEvidence('只核对这段话的数字', [], 'b1', url).reviewRequested).toBe(false)
    expect(isReadOnlyReviewGoal('只看已提交和未提交的作业，核对提交状态')).toBe(true)
    expect(isReadOnlyReviewGoal('帮我看下本章测验怎么做')).toBe(false)
    expect(isReadOnlyReviewGoal('只读属性是什么')).toBe(false)
    expect(isReadOnlyReviewGoal('解释“只读核对当前章节测验”这句话')).toBe(false)
    expect(isReadOnlyReviewGoal('只读复核《保存与提交》中的数据')).toBe(true)
  })

  it('本地任务提到章节或网页不要求核验网页，尚未读页不能宣称已核对当前网页', () => {
    const text = '只读查看题库附件里的章节测验记录'
    expect(reviewEvidence(text, [], 'b1', url).reviewRequested).toBe(false)
    expect(reviewEvidence(text, [tool('read_range')], 'b1', url).reviewRequested).toBe(false)
    expect(reviewEvidence('只核对网页这个词的含义', [], 'b1', url).reviewRequested).toBe(false)
    expect(reviewEvidence('只读核对当前章节', [], 'b1', url)).toMatchObject({
      reviewRequested: true, reviewObservationId: undefined,
    })
    expect(reviewEvidence('只看题库列表', [tool('browser_find')], 'b1', url)).toMatchObject({
      reviewRequested: true, reviewObservationId: undefined,
    })
  })

  it('受控登录不代替最后的复核，也不能掩盖其它写入、挑战或明确禁止登录的指令', () => {
    const login = (patch = {}) => ({ ...site('sign-in', { navigation_only:undefined, authentication_only:true,
      observed_browser_id:'original', result:{ loggedIn:true }, ...patch }), name:'browser_site_academy__login' })
    expect(verify([nav, login(), list, opened, answers])).toBe('answers')
    const prompt = { result:{ status:'login_required' } }
    expect(toolReceipt(prompt).result?.loginRequired).toBe(true)
    for (const result of [prompt.result, { loginRequired:true }]) {
      const needsLogin = site('first-list', { navigation_only:undefined, read_only:true, observed:false, result,
        observation_id:undefined, observed_browser_id:undefined, observed_at:undefined })
      expect(verify([nav, needsLogin, login(), list, opened, answers])).toBe('answers')
      expect(verify([nav, needsLogin, login({ authentication_only:undefined, read_only:true }), list, opened, answers])).toBe('answers')
      expect(verify([nav, needsLogin, login()])).toBeUndefined()
      expect(verify([nav, needsLogin, answers])).toBeUndefined()
      expect(verify([nav, needsLogin, list, opened, answers])).toBeUndefined()
      expect(verify([login(), needsLogin, answers])).toBeUndefined()
      expect(verify([site('write', { navigation_only:undefined, result }), login(), answers])).toBeUndefined()
    }
    expect(verify([answers, login()])).toBeUndefined()
    expect(verify([login(), answers], request + ' 不要登录。')).toBeUndefined()
    expect(verify([login(), answers], request + ' 禁止使用凭据。')).toBeUndefined()
    expect(verify([login(), tool('browser_type'), answers])).toBeUndefined()
    expect(verify([{ ...login(), name }, answers])).toBeUndefined()
    for (const patch of [
      { authentication_only:undefined, result:{ authentication_only:true, loggedIn:true } },
      { result:{ loggedIn:false } }, { result:{ loggedIn:true, challenge:true } },
      { repository:{ ...repository, revision:'old' } }, { observed:false }, { observation_id:'wrong' },
      { workflowPending:true }, { navigation_only:true }, { read_only:true },
    ]) expect(verify([login(patch), answers])).toBeUndefined()
  })

  it('真实收尾路径需要最后一页的作业证据，旧页或写操作不能被后续回答覆盖', () => {
    const finish = { ...tool('browser_finish'), result: '{"ok":true,"finished":true,"status":"done"}' }
    const completed = site('answers', { navigation_only: undefined, read_only: true, observed_at: Date.now() })
    const snapshot = (steps: ImportTaskStep[]) => ({
      goalText: request, todos: [], browserId: 'b1', url, ...reviewEvidence(request, steps, 'b1', url),
      steps: steps.map(row => ({ ...row, name: row.name! })),
    })
    for (const steps of [[nav, list, opened], [nav, opened, tool('browser_type'), completed]]) {
      expect(canReviewFinalReply(snapshot(steps))).toBe(false)
      expect(currentTaskFinish(snapshot([...steps, finish]))).toBeUndefined()
    }
    const steps = [nav, list, opened, completed]
    expect(canReviewFinalReply(snapshot(steps))).toBe(true)
    expect(currentTaskFinish(snapshot([...steps, finish]))).toBe('done')
  })

  it('详情页只返回所在文档的提示后，必须重新读取列表才可结束', () => {
    const text = '这门课现在还有哪些作业没交？请重新只看作业列表，核对名称和状态，不打开作业，不填写、不暂存、不提交。'
    const route = (patch = {}) => site('detail', {
      observed:false, read_only:true, document_list_only:true, navigation_only:undefined,
      observation_id:undefined, observed_browser_id:undefined, observed_at:undefined,
      result:{ status:'homework_open' }, ...patch,
    })
    const current = site('current-list', { result:{ status:'listed', all_read:true } })
    const select = { ...tool('browser_select_tab'), result:'{"ok":true,"browser_id":"b1"}' }
    const courses = site('courses', { observed_browser_id:'elsewhere' })
    expect(verify([route(), courses, current], text)).toBe(current.id)
    expect(verify([route(), select, answers], text)).toBe(answers.id)
    const compact = { ...route(), result:JSON.stringify(toolReceipt(JSON.parse(route().result!))) }
    expect(verify([compact, current], text)).toBe(current.id)
    expect(verify([route()], text)).toBeUndefined()
    expect(verify([current, route()], text)).toBeUndefined()
    expect(verify([route(), courses], text)).toBeUndefined()
    for (const patch of [
      { document_list_only:undefined, result:{ document_list_only:true } },
      { read_only:false }, { observed:true }, { navigation_only:true }, { authentication_only:true },
      { repository:{ ...repository, revision:'old' } }, { result:{ noProgress:true } },
      { result:{ complete:false } }, { result:{ pageLoadTimedOut:true } }, { result:{ challenge:true } },
      { result:{ loggedIn:false } }, { result:{ workflowPending:true } }, { workflowPending:true },
      { result:{ status:'pending' } }, { observation_id:'bogus' }, { resultUncertain:true },
    ]) expect(verify([route(patch), current], text), JSON.stringify(patch)).toBeUndefined()
  })

  it('纯查询工具显式返回的版本与观察标记同样必须有效', () => {
    const passive = (patch = {}) => ({ ...site('inspect', { navigation_only: undefined, read_only: true, ...patch }),
      name: 'browser_site_academy__inspect' })
    expect(verify([passive()])).toBe('inspect')
    expect(verify([passive({ repository: { ...repository, revision: 'stale' } }), answers])).toBeUndefined()
    expect(verify([passive({ observed: false })])).toBeUndefined()
    expect(verify([site('failed-link', { observed: false, result: { noProgress: true } }), answers])).toBeUndefined()
  })

  it('慢网等待和查询标签可用于到达目标，等候结束后仍需新证据', () => {
    const call = (name: string, args = {}) => ({ ...tool(name), arguments: JSON.stringify(args), result: '{"ok":true}' })
    const wait = call('browser_wait', { until: 'selector', selector: 'main' })
    const home = call('browser_home_shortcuts', { action: 'list' })
    const select = call('browser_select_tab', { browser_id: 'b1' })
    const info = [call('browser_run_status'), call('browser_site_graph', { action: 'get' }), call('browser_todo', { action: 'check' })]
    expect(verify([home, nav, ...info, select, wait, answers])).toBe('answers')
    expect(verify([read(), ...info, wait])).toBeUndefined()
    expect(verify([read(), home])).toBeUndefined()
    const inBackground = { ...home, result: '{"ok":true,"pagePreserved":true}' }
    expect(verify([inBackground])).toBeUndefined()
    expect(verify([answers, inBackground])).toBe('answers')
    expect(verify([answers, { ...inBackground, arguments: '{"action":"remove"}' }])).toBeUndefined()
    expect(verify([home, answers], goal)).toBeUndefined()
    expect(verify([call('browser_wait', { fn:'document.body.click()' }), answers])).toBeUndefined()
    expect(verify([call('browser_site_graph', { action:'upsert_site' }), answers])).toBeUndefined()
    expect(verify([call('browser_home_shortcuts', { action:'add' }), answers])).toBeUndefined()
  })

  it('跳转、切换标签、打开弹窗都不能沿用旧证据，禁止跳转的请求保留原限制', () => {
    for (const change of [nav, opened, { ...tool('browser_select_tab'), result: '{"ok":true,"browser_id":"b1"}' },
      { ...tool('browser_open_tab'), result: '{"ok":true}' }]) {
      expect(verify([read(), change])).toBeUndefined()
      expect(verify([change, read()])).toBe('page')
      expect(verify([change, read()], goal)).toBeUndefined()
      expect(verify([change, read()], '只读核对当前页面，不切换标签。')).toBeUndefined()
    }
    expect(verify([nav, list])).toBeUndefined()
    expect(verify([nav, list, opened, site('old', { observed_at: now - 120001 })])).toBeUndefined()
    expect(verify([nav, list, opened, site('other', { observed_browser_id: 'other' })])).toBeUndefined()
    expect(verify([nav, site('other-id', { observation_id: 'forged' })])).toBeUndefined()
    expect(verify([nav, site('loaded')], '只看当前页面的结果')).toBeUndefined()
  })

  it('包内声明、失败或未确认的操作、写入和过期仓库不能被最后一次读取掩盖', () => {
    for (const invalid of [
      { ...nav, result: '{"ok":false}' }, { ...nav, result: '{"ok":true,"url":"javascript:noop"}' },
      { ...tool('browser_eval'), arguments: '{"script":"document.body.click()"}' },
      site('write', { navigation_only: undefined, result: { navigation_only: true, read_only: true } }),
      site('unknown', { navigation_only: undefined }), site('mixed', { read_only: true }),
      site('stale', { repository: { ...repository, revision: 'old' } }),
      site('forged', { repository: { ...repository, sha256: 'other' } }),
      site('denied', { denied: true }), site('error', { resultUncertain: true }),
      site('blocked', { result: { noProgress: true } }), site('missing', { observed: undefined }),
      tool('browser_click'), tool('browser_set_checked'), tool('browser_type'), tool('browser_watch'),
    ]) expect(verify([nav, invalid, answers]), invalid.id).toBeUndefined()
  })

  it('长列表只保留宿主签发的导航标记，正文不能冒充导航', () => {
    const compact = (navigation_only?: boolean) => {
      const step = site('long', { navigation_only, result: { navigation_only: true, body: 'a'.repeat(18000) } })
      return { ...step, result: projectToolResult(step.result, 4096) }
    }
    expect(verify([nav, compact(true)])).toBe('long')
    expect(verify([nav, compact(), answers])).toBeUndefined()
  })
  it('多用途仓库工具按宿主实际调用判定只读，加载工具不影响收尾', () => {
    const binding = runtimeBinding(), name = 'browser_site_academy__read_catalog'
    const receipt = { ok: true, observed: true, read_only: true,
      repository: { id: binding.siteId, revision: binding.revision, sha256: binding.runtime.bundle.sha256 },
      observation_id: name, observed_browser_id: 'b1', observed_at: now }
    const step = (patch = {}): ImportTaskStep => ({ ...tool(name), result: JSON.stringify({ ...receipt, ...patch }) })
    expect(reviewObservationId(goal, [tool('load_agent_tools'), step()], 'b1', url, now)).toBe(name)
    for (const patch of [{ read_only: false }, { read_only: undefined, result: { read_only: true } }, { observed: false },
      { repository: { ...receipt.repository, revision: 'old' } }, { repository: { ...receipt.repository, sha256: 'wrong' } },
      { observation_id: 'forged' }, { observed_browser_id: 'other' }, { observed_at: now - 120001 }]) {
      expect(reviewObservationId(goal, [step(patch)], 'b1', url, now), JSON.stringify(patch)).toBeUndefined()
    }
    expect(reviewObservationId(goal, [step({ read_only: false }), read()], 'b1', url, now)).toBeUndefined()
  })
  it('requires an explicit read-only user goal and rejects active course instructions', () => {
    expect(isReadOnlyReviewGoal(goal)).toBe(true)
    expect(isReadOnlyReviewGoal('只读查看已完成章节的成绩')).toBe(true)
    for (const text of ['完成整门课', '继续', '核对题号', '只读复核后提交作业', '只读查看，然后完成2.1章节', '只读查看后点击下一章', '只读分析后播放视频']) {
      expect(isReadOnlyReviewGoal(text), text).toBe(false)
    }
  })

  it('allows a fresh host observation after read-only extraction, never relying on the summary or eval result', () => {
    const extraction = { ...tool('browser_eval'), arguments: JSON.stringify({ script: 'document.body.textContent' }) }
    const steps = [tool('read_agent_skill_file'), extraction, tool('browser_finish', 'failed'), read(), tool('browser_finish', 'running')]
    expect(reviewObservationId(goal, steps, 'b1', url, now)).toBe('page')
    expect(reviewObservationId(undefined, steps, 'b1', url, now)).toBeUndefined()
    expect(reviewObservationId('完成整门课', steps, 'b1', url, now)).toBeUndefined()
    expect(reviewObservationId(goal, [tool('browser_eval')], 'b1', url, now)).toBeUndefined()
    expect(reviewObservationId(goal, [read(), extraction], 'b1', url, now)).toBe('page')
    expect(reviewObservationId(goal, [read(), tool('browser_eval')], 'b1', url, now)).toBeUndefined()
    expect(reviewObservationId(goal, [tool('browser_eval'), read()], 'b1', url, now)).toBeUndefined()
    expect(reviewObservationId(goal, [read(), tool('browser_find')], 'b1', url, now)).toBe('page')
    expect(reviewObservationId(goal, [read(), tool('browser_scroll')], 'b1', url, now)).toBeUndefined()
    expect(reviewObservationId(goal, [tool('browser_scroll'), read(), tool('browser_find')], 'b1', url, now)).toBe('page')
  })

  it('rejects runs with actions, incomplete/unknown tools or invalid observations', () => {
    for (const name of ['browser_click', 'browser_set_checked', 'browser_type', 'browser_watch', 'browser_navigate', 'write_agent_skill_file', 'unknown_tool']) {
      expect(reviewObservationId(goal, [tool(name), read()], 'b1', url, now), name).toBeUndefined()
    }
    for (const state of ['failed', 'running'] as const) {
      expect(reviewObservationId(goal, [tool('browser_eval', state), read()], 'b1', url, now)).toBeUndefined()
    }
    for (const patch of [{ ok: false }, { error: 'failed' }, { empty: true }, { snapshotStale: true }, { observation_id: 'other' },
      { observed_browser_id: 'other' }, { observed_at: now - 120_001 }, { observed_at: now + 1 }, { observed_at: undefined }, { url: 'https://other.example.com' }]) {
      expect(reviewObservationId(goal, [read(patch)], 'b1', url, now), JSON.stringify(patch)).toBeUndefined()
    }
    expect(reviewObservationId(goal, [read()], '', url, now)).toBeUndefined()
    expect(reviewObservationId(goal, [{ ...read(), result: 'invalid json' }], 'b1', url, now)).toBeUndefined()
  })
})
