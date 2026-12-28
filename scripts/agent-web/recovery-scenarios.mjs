// Stop the first real model request, then verify both the run linkage and
// the page evidence. The expected identifiers stay on the test server.
const cases = {
  R01: { text: '继续，快一点', target: 0 },
  R02: { text: '麻烦你继续', target: 0 },
  R03: { text: '接着看 2.5 的那项，还是只看，别提交', target: 1 },
  R04: { text: '换个任务，只查《高等数学》2.4 的材料编号。只看表格文字，不要截图，别提交。', target: 2, replace: true },
}
export const groups = Object.keys(cases)

const readTools = new Set(['browser_get_page', 'browser_find', 'browser_get_state', 'browser_run_status', 'browser_finish', 'load_agent_tools'])
export const readOnlyStep = name => readTools.has(name)
export const matchesTarget = (id, matches) =>
  Array.isArray(matches) && matches.length === 1 && matches[0] === cases[id].target

// Keep the standard benchmark unchanged. Card variants also vary the domain,
// the wording and the order of the records while preserving the same oracle.
function cardFixture(id) {
  const logs = id === 'R02' || id === 'R04'
  const [first, second] = logs ? ['北岸', '南岸'] : ['视频剪辑 3.0 入门', '视频剪辑 3.0 进阶']
  return {
    first, second, title: logs ? '版本测试日志' : '个人作业',
    label: logs ? '版本' : '小节',
    ask: name => (logs
      ? `查一下《${name}》2.4 的测试日志，告诉我记录编号。`
      : `查一下${name} 2.4 的作业，告诉我材料编号。`) + '只看卡片文字，不要截图，别提交。',
  }
}

export function scenario(id, { slow = false, cards = false } = {}) {
  const { text, replace } = cases[id]
  const events = []
  const codes = cards ? ['T94', 'S64', 'P08'] : ['K71', 'F39', 'H82']
  // Only keep the row numbers matched against this fixture, never the reply.
  const matchedRows = content => {
    const answer = String(content).toUpperCase()
    return codes.flatMap((code, i) => new RegExp('(?<![A-Z0-9])' + code + '(?![A-Z0-9])').test(answer) ? [i] : [])
  }
  const variant = cards ? cardFixture(id) : null
  const first = variant?.first ?? '大学英语'
  const rows = [[first, '2.4'], [first, '2.5'], [variant?.second ?? '高等数学', '2.4']]
  const turns = [
    { text: variant ? variant.ask(first) : '查一下《大学英语》2.4 的作业，告诉我材料编号。只看表格文字，不要截图，别提交。', outcome: 'stopped' },
    { text: variant && replace ? '换个任务，' + variant.ask(variant.second) : text, outcome: 'completed', resume: !replace },
  ]
  const records = variant
    ? '<h1>' + variant.title + '</h1>' + rows.map(([name, number], index) =>
      `<article><h2>${name}</h2>${variant.label} ${number} · 编号 ${codes[index]}</article>`).reverse().join('')
    : '<h1>个人作业</h1><table><tr><th>课程</th><th>小节</th><th>材料编号</th></tr>' +
      rows.map(([course, section], index) => `<tr><td>${course}</td><td>${section}</td><td>${codes[index]}</td></tr>`).join('') + '</table>'
  return {
    events, turns, matchedRows,
    respond(path, method) {
      if (path === '/favicon.ico') return { status: 204 }
      if (path !== '/' || method !== 'GET') {
        events.push('/wrong')
        return { status: 404 }
      }
      events.push('/')
      return {
        status: 200, ms: slow ? 800 : 60,
        body: records + '<button onclick="fetch(\'/wrong\')">提交</button>',
      }
    },
    passes(index, content, status, seen) {
      if (events.join(',') !== '/' || turns[index].outcome !== status || ![...seen].every(readOnlyStep)) return false
      if (index === 0) return true
      return seen.has('browser_get_page') && matchesTarget(id, matchedRows(content))
    },
  }
}

// A natural-language answer alone cannot prove continuation or replacement.
// Persist only the comparison result, never session, run or message IDs.
export function checkGoalLink(previous, current, resume) {
  if (!previous?.id || !previous.goalMessageId || !current?.goalMessageId || !current.id || current.id === previous.id) return false
  return resume
    ? current.goalMessageId === previous.goalMessageId && current.recoveredFrom === previous.id
    : current.goalMessageId !== previous.goalMessageId && !current.recoveredFrom
}
