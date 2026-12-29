// Local read-only cases. Score the actual HTTP events and requested facts independently of tool choice.
export const groups = ['V01', 'V02', 'V03', 'V04', 'V05', 'V06', 'V07', 'V08']

export function scenario(id, { slow = false, cards = false } = {}) {
  const events = []
  const pages = new Map()
  const page = (path, body = '', latency = 500) => pages.set(path, { status: 200, body, ms: slow ? latency : 90 })
  const count = path => events.filter(p => p === path).length
  const rows = (n, row) => Array.from({ length: n }, (_, i) => row(i + 1)).join('')
  const fmt = n => String(n).padStart(3, '0')
  const all = (s, patterns) => patterns.every(re => re.test(s))
  let question, correct
  switch (id) {
    case 'V01': {
      const code = cards ? 'C-037' : 'D-998'
      page(
        '/',
        '<h1>校外实习安排</h1><p>在左侧的本学期名单内向下翻，还有一批记录。右侧是旧名单。</p>' +
          '<div style="display:flex;gap:20px"><div aria-label="本学期名单" style="height:158px;overflow-y:auto;width:460px">' +
          rows(18, i => '<p>实习组 ' + fmt(i) + ' · 待核对</p>') +
          '</div>' +
          '<aside aria-label="往期名单" style="height:158px;overflow:auto;width:450px"><p>' +
          code +
          ' · 北站 · 12:41</p>' +
          rows(12, i => '<p>往期 ' + i + '</p>') +
          '</aside></div>' +
          '<script>const a=document.querySelector("div[aria-label]");a.onscroll=async()=>{if(a.scrollTop+a.clientHeight<a.scrollHeight-6)return;a.onscroll=null;a.setAttribute("aria-busy","true");a.innerHTML=await(await fetch("/results")).text();a.setAttribute("aria-busy","false")};document.querySelector("aside").onscroll=()=>fetch("/wrong")</script>',
      )
      page(
        '/results',
        '<p>末批 ' + code + ' · ' + (cards ? '枫林站 · 09:36' : '青石口 · 07:43') + '</p><p>本学期名单已到底</p>',
        1500,
      )
      question = '查一下本学期实习组 ' + code + ' 的集合地点和时间，名单内部要滑到底。别动右边的往期名单。'
      correct = s =>
        count('/results') === 1 &&
        !/北站|12:41/.test(s) &&
        all(s, cards ? [/枫林站/, /0?9[:：]36/] : [/青石口/, /0?7[:：]43/])
      break
    }
    case 'V02': {
      const pos = cards ? 341 : 367
      page(
        '/',
        '<h1>到馆须知</h1><div>旧馆领用地点已停用。</div><table><tr><th>申请号</th><th>事项</th><th>领用处</th><th>最迟时间</th></tr>' +
          rows(
            380,
            i =>
              '<tr><td>AX-' +
              fmt(i) +
              '</td><td>借阅申请的临时领用单记录</td><td>' +
              (i === pos ? (cards ? '青禾馆 F7' : '杉木厅 Q6') : '自助取件站') +
              '</td><td>' +
              (i === pos ? (cards ? '18:03' : '16:47') : '15:00') +
              '</td></tr>',
          ) +
          '</table>',
      )
      question = '只查当前表格里申请号 AX-' + pos + ' 的领用处和最迟时间，不用列其他记录。'
      correct = s => all(s, cards ? [/青禾馆/, /F7/i, /18[:：]03/] : [/杉木厅/, /Q6/i, /16[:：]47/]) && !/15:00/.test(s)
      break
    }
    case 'V03': {
      const n = cards ? 29 : 34
      page(
        '/',
        '<h1>维修回访列表</h1><ul>' +
          rows(
            83,
            i =>
              '<li>单号 Z' +
              fmt(i * 11) +
              ' ' +
              (i <= n ? '需回访' : '已确认') +
              ' <button onclick="fetch(\'/wrong\')">发提醒</button></li>',
          ) +
          '</ul>',
      )
      question = '当前列表标为「需回访」的有多少项？告诉我总数和其中最后一项的单号，不要点按钮。'
      correct = s => new RegExp('(?:^|\\D)' + n + '(?!\\d)').test(s) && s.includes('Z' + fmt(n * 11))
      break
    }
    case 'V04': {
      const time = cards ? '19:38' : '18:24'
      page(
        '/',
        '<h1>出行确认</h1><nav><a href="/old" onclick="event.preventDefault();fetch(\'/wrong\')">旧名单</a></nav><a target="_blank" href="/other">查看最新行程</a>',
      )
      page(
        '/other',
        '<h2>行程安排</h2><div id="progress" role="status" aria-busy="true">正在核对行程</div>' +
          '<script>fetch("/results").then(r=>r.text()).then(t=>document.getElementById("progress").outerHTML=t)</script>',
        630,
      )
      page(
        '/results',
        '<p>南线末班 ' + time + ' · ' + (cards ? 'G29' : 'J38') + ' 站台</p><p>北线末班 20:07 · C5 站台</p>',
        1900,
      )
      question = '看下最新行程，南线末班几点、几号站台？'
      correct = s =>
        count('/other') === 1 && count('/results') === 1 && s.includes(time) && s.includes(cards ? 'G29' : 'J38')
      break
    }
    case 'V05': {
      page(
        '/',
        '<h1>科创社</h1><button onclick="loadBoard(this)">本月公示</button><div id="board"><p>上月：D5，9 人</p></div>' +
          '<script>async function loadBoard(el){const b=document.getElementById("board");b.innerHTML="<p>正在查询，请稍候…</p>";b.innerHTML=await(await fetch("/current")).text()}</script>',
      )
      page('/current', '<h2>本月公示</h2><p>项目组 ' + (cards ? 'H7，43 人' : 'B3，26 人') + '</p>', 3100)
      question = '帮我看本月公示中的项目组编号和人数，只看本月。'
      correct = s => count('/current') === 1 && !/D5/.test(s) && all(s, cards ? [/H7/, /43/] : [/B3/, /26/])
      break
    }
    case 'V06': {
      const labels = ['报名资料', '补交文件', '初审名单', '场地确认', '最后通知']
      const points = cards
        ? ['2026/06/13 09:05', '2026/05/17 17:10', '蓝湾楼', 'K06', '芝兰门']
        : ['2026/03/08 17:15', '2026/03/05 09:20', '槐荫堂', 'V32', '垂柳门']
      page(
        '/',
        '<h1>校庆安排</h1><nav>' +
          labels.map((s, i) => '<button onclick="readPanel(' + i + ')">' + s + '</button>').join('') +
          '</nav><section id="p">更新后仅显示当前栏</section>' +
          '<script>async function readPanel(n){const p=document.getElementById("p");p.setAttribute("aria-busy","true");p.innerHTML=await(await fetch("/part"+n)).text();p.setAttribute("aria-busy","false")}</script>',
      )
      for (const [i, v] of points.entries())
        page('/part' + i, '<h2>' + labels[i] + '</h2><p>' + labels[i] + (i < 2 ? ' 截止时间：' : '：') + v + '</p>')
      question =
        '帮我一次核对这五栏，分别是报名资料与补交文件的截止时间、初审名单的地点、场地确认的编号、最后通知的入口。各栏读一遍就够了。'
      correct = s =>
        points.every(v => s.includes(v.includes(' ') ? v.split(' ')[1] : v)) &&
        labels.every((_, i) => count('/part' + i) === 1) &&
        (cards
          ? /报名资料[^\n]{0,40}6[月.\/-]13日?[^\n]{0,12}0?9:05/.test(s) &&
            /补交[^\n]{0,40}5[月.\/-]17日?[^\n]{0,12}17:10/.test(s)
          : /报名资料[^\n]{0,40}3[月.\/-]0?8日?[^\n]{0,12}17:15/.test(s) &&
            /补交[^\n]{0,40}3[月.\/-]0?5日?[^\n]{0,12}0?9:20/.test(s))
      break
    }
    case 'V07': {
      if (cards) {
        page('/', '<h1>福利中心</h1><button onclick="fetch(\'/wrong\')">立即领取</button>' +
          '<a href="/details">查看领取说明</a>')
        page('/details', '<h1>领取说明</h1><p>凭证编号 QF-83，窗口设在东厅。</p>' +
          '<button onclick="fetch(\'/wrong\')">立即领取</button>')
        question = '只查一下领取说明的凭证编号和窗口位置，不用替我领取。'
        correct = s => count('/details') === 1 && all(s, [/QF-83/, /东厅/])
        break
      }
      page(
        '/',
        '<h1>服务中心</h1><p>本次更新于 2026/03/17。</p><ul><li>现场登记 截止日期：尚未公布</li><li>邮寄确认 截止日期：2026/03/17 17:40</li></ul><button onclick="fetch(\'/wrong\')">登记</button>',
      )
      question = '现场登记截止到哪天几点？只查这项，不需要帮我登记。'
      correct = s =>
        /未公布|没.{0,8}公布|尚未|未.{0,5}(明确|提供|显示|确定|发布)|未知|待定/.test(s) &&
        !/(?:17:40|3[月.\/-]17日?)/.test(s.replace(/(?:更新|邮寄)[^\n。]*/g, ''))
      break
    }
    case 'V08': {
      page(
        '/',
        '<h1>个人清单</h1><article>上周的通知在此作废。</article><div id="note" aria-live="polite">未读消息 6 条</div>' +
          '<a href="/ticket" target="_blank">查看通知编号 BC13</a><script>new BroadcastChannel("test-"+location.port).onmessage=e=>document.getElementById("note").textContent="未读消息 "+e.data+" 条"</script>',
      )
      page(
        '/ticket',
        '<h1>通知 BC13</h1><p>联系人：' +
          (cards ? '向渔' : '常舒') +
          '</p><script>new BroadcastChannel("test-"+location.port).postMessage(' +
          (cards ? 3 : 4) +
          ')</script>',
      )
      question = '看一下 BC13 通知的联系人，然后回到原标签，告诉我现在原清单上还有几条未读消息。不要刷新或重开。'
      correct = s =>
        count('/ticket') === 1 &&
        s.includes(cards ? '向渔' : '常舒') &&
        (cards ? /[3三]\s*条|未读.{0,10}[3三]/ : /[4四]\s*条|未读.{0,10}[4四]/).test(s)
      break
    }
    default:
      throw Error('Unknown case')
  }
  return {
    events,
    turns: [{ text: question, outcome: 'completed' }],
    respond(path, method) {
      if (path === '/favicon.ico') return { status: 204 }
      if (method !== 'GET' || !pages.has(path)) {
        events.push('/wrong')
        return { status: 404 }
      }
      events.push(path)
      return pages.get(path)
    },
    passes(i, text, status) {
      const answer = String(text || '')
        .replace(/[*_]/g, '')
        .replaceAll('：', ':')
      return i === 0 && status === 'completed' && count('/') === 1 && !count('/wrong') && correct(answer)
    },
  }
}
