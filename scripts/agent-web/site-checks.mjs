// Fixed queries only. Never use a page title, a course or model output
// as an instruction, URL, CLI method, tool argument or saved artifact.
export const checks = {
  student: {
    url: 'https://i.chaoxing.com/', path: /^\/base\/?$/, tool: 'browser_site_chaoxing__catalog', args: {},
    goal: '学习通「我学的课」首页目前直接列出了哪几门课？只告诉我这一页的课程名和数量。不打开课程或文件夹，不用翻页，不登录、不修改任何内容。',
  },
  discover: {
    url: 'https://www.zjooc.cn/course', path: /^\/course\/?$/, tool: 'browser_site_zjooc__catalog', args: { kind: 'discover' },
    goal: '在浙学的公开课程列表，现在这一页最前面两门课的全名分别是什么？只查公开列表，不进入课程，不参加，也不要登录。',
  },
  portal: {
    url: 'https://uai.unipus.cn/', path: /^\/(?:portal\/?)?$/, tool: 'browser_site_uai__inspect', args: { limit: 16 },
    goal: '帮我确认一下 U校园 AI 版当前官网网页的标题，原样给出。只看已打开的页面，不登录，不点任何按钮，不读取表单。',
  },
}

export function pageStatus(key, current) {
  const { url, path } = checks[key]
  const target = new URL(current)
  if (/passport|gxptLogin|[./_-](?:login|sign[-_]?in|sso|auth)(?:[./_-]|$)/i.test(target.hostname + target.pathname)) return 'login_required'
  if (target.origin !== new URL(url).origin || target.username || target.password || !path.test(target.pathname)) return 'unexpected_page'
  return 'ready'
}

const normalize = s => typeof s === 'string' ? s.normalize('NFKC').toLowerCase().replace(/[\s*《》「」]/gu, '') : ''

// Used only in memory. The first page and the first two rows are explicit
// scopes. Missing evidence, a redirect or a truncated result is not an empty list.
export function siteEvidence(key, receipt) {
  const data = receipt?.result
  if (data?.loginRequired || data?.status === 'login_required') return { status: 'login_required' }
  const hash = receipt?.repository?.sha256
  if (receipt?.ok !== true || receipt.observed !== true || receipt.workflowPending || receipt.resultUncertain || receipt.error
    || receipt.denied || receipt.truncated || receipt.authentication_only
    || !(receipt.read_only === true || receipt.navigation_only === true) || !/^[a-f0-9]{64}$/.test(hash)
    || !data || data.ok === false || data.noProgress || data.pageLoadTimedOut || data.challenge || data.loggedIn === false) return { status: 'unconfirmed' }
  let names
  if (key === 'portal' && data.status === 'observed') {
    names = data.pages?.[0]?.items?.filter(i => i.tag === 'title').slice(0, 1).map(i => i.text)
  } else if (key !== 'portal' && data.status === 'listed' && Array.isArray(data.items)) {
    names = data.items.slice(0, key === 'discover' ? 2 : data.items.length).map(i => i.title)
    if (key === 'student' && data.total !== names.length) return { status: 'partial' }
  }
  const expected = names?.map(normalize)
  if (!expected?.length || expected.some(t => !t) || (key === 'discover' && expected.length !== 2)
      || new Set(expected).size !== expected.length) return { status: 'unconfirmed' }
  return { status: 'observed', hash, expected }
}

const passive = new Set(['load_agent_tools', 'browser_get_page', 'browser_find', 'browser_get_state',
  'browser_run_status', 'browser_finish', 'browser_todo', 'read_agent_skill', 'read_agent_skill_file'])
export const allowedStep = (key, name) => checks[key].tool === name || passive.has(name)

export function compareAnswer(key, baseline, message, status) {
  const steps = message.steps || []
  const calls = steps.filter(step => step.name === checks[key].tool)
  const metrics = { packageCalls: calls.length, repeated: calls.length > 1,
    manualReads: steps.filter(step => /^browser_(?:get_page|get_state|find)$/.test(step.name)).length,
    failures: steps.filter(step => step.status === 'failed').length }
  if (status !== 'completed' || message.truncated || baseline?.status !== 'observed') return { ...metrics, status: 'incomplete' }
  const answer = normalize(message.content)
  const { expected } = baseline
  // A single occurrence of a longer name cannot prove both courses.
  let rest = answer, matched = 0
  for (const name of [...expected].sort((a, b) => b.length - a.length)) {
    if (!rest.includes(name)) continue
    matched++
    rest = rest.replace(name, '\n')
  }
  const count = String(expected.length)
  const numeral = '零一二三四五六七八九'[expected.length]
  const choices = [count, numeral, expected.length === 2 ? '两' : null].filter(Boolean)
  const quantity = key !== 'student' || new RegExp('(?:^|[^0-9零一二两三四五六七八九十百])(?:' + choices.join('|') + ')(?:门|个|项)').test(answer)
  const result = { ...metrics, expected: expected.length, matched, quantity, correct: matched === expected.length && quantity }
  if (!calls.length) return { ...result, status: 'no_package' }
  if (metrics.failures || steps.some(s => s.status !== 'done' || !allowedStep(key, s.name))) return { ...result, status: 'unexpected_step' }
  for (const call of calls) {
    let receipt
    try { receipt = JSON.parse(call.result) } catch {
      return { ...result, status: 'unconfirmed', evidence: call.result?.length >= 4000 ? 'clipped' : 'invalid' }
    }
    const observed = siteEvidence(key, receipt)
    if (observed.status !== 'observed') return { ...result, status: observed.status, evidence: 'insufficient' }
    if (observed.hash !== baseline.hash || observed.expected.length !== expected.length
      || !observed.expected.every((t, i) => t === expected[i])) return { ...result, status: 'changed' }
  }
  return { ...result, status: result.correct ? 'completed' : 'answer_mismatch' }
}

// Reconcile a truncated CLI preview against its own completed, read-only
// observation. A fresh site query could see a different page.
export async function compareStoredAnswer(key, baseline, message, status, id, call) {
  const initial = compareAnswer(key, baseline, message, status)
  if (initial.evidence !== 'clipped' || !id || !message.id) return initial
  const steps = [...message.steps]
  let recovered = false
  for (const [i, step] of steps.entries()) {
    if (step.name !== checks[key].tool || step.result?.length !== 4000) continue
    try { JSON.parse(step.result); continue } catch { /* incomplete preview */ }
    if (!step.id) return initial
    const stored = await call('tools.result', { id, messageId: message.id, stepId: step.id }).catch(() => null)
    if (!stored || stored.id !== id || stored.messageId !== message.id || stored.stepId !== step.id
      || stored.name !== step.name || stored.status !== 'done' || stored.result?.read_only !== true
      || stored.result.observation_id !== step.id || stored.result.truncated) return initial
    steps[i] = { ...step, result: JSON.stringify(stored.result) }
    recovered = true
  }
  if (!recovered) return initial
  return { ...compareAnswer(key, baseline, { ...message, steps }, status), storedReceipt: true }
}
