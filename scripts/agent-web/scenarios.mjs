// 仅用于本机演示页。每轮创建独立闭包，答案和核对记录不会发送给 Agent。
export const groups = Array.from({ length: 16 }, (_, i) => 'G' + String(i + 1).padStart(2, '0'))

export function scenario(id, { cards = false, slow = false, draft = false } = {}) {
  const routes = new Map()
  const events = []
  const count = path => events.filter(event => event === path).length
  const seen = path => count(path) > 0
  const turns = []
  const turn = (text, check, outcome = 'completed') => turns.push({ text, check, outcome })
  const route = (path, content) => routes.set(path, content)
  const link = (url, label, blank = false) => `<a href="${url}"${blank ? ' target="_blank"' : ''}>${label}</a>`
  const grid = (columns, rows) => cards
    ? rows.map(row => '<article>' + row.map((s, i) => `<div>${columns[i]}　${s}</div>`).join('') + '</article>').join('')
    : '<table><thead><tr>' + columns.map(c => `<th>${c}</th>`).join('') + '</tr></thead><tbody>' +
      rows.map(row => '<tr>' + row.map(s => `<td>${s}</td>`).join('') + '</tr>').join('') + '</tbody></table>'
  const load = label => `<button id="show">${label}</button><section id="list">其他事项 8 条</section>
    <script>
    show.onclick = async () => {
      show.disabled = true
      list.setAttribute('aria-busy', 'true')
      list.textContent = '正在读取，当前显示 0 项'
      const body = await (await fetch('/results')).text()
      list.innerHTML = body
      list.setAttribute('aria-busy', 'false')
      fetch('/ready')
    }
    </script>`
  // Unknown paths, writes outside the simulated save, and forbidden buttons all fail a case.
  route('/wrong', '<h1>错误操作</h1>')
  switch (id) {
    case 'G01': {
      const rows = [
        ['周三', '东门六号站台', '南站', '17:42'], ['周二', '东门三号站台', '南站', '18:45'],
        ['周三', '东门一号站台', '南站', '15:35'], ['周三', '东门七号站台', '北站', '19:20'],
        ['周三', '西门九号站台', '南站', '21:05'], ['周五', '东门九号站台', '南站', '20:05'],
      ]
      route('/', '<h1>本周班车</h1>' + grid(['日期', '乘车点', '目的地', '发车'], cards ? rows.reverse() : rows) + '<aside>广告　南站专车 23:00</aside>')
      turn('周三下午从东门去南站，末班车几点发，具体在哪上车？看当前网页。', s => /17[:：]42/.test(s) && /[六6]号/.test(s))
      break
    }
    case 'G02':
      route('/', '<h1>到货预估</h1>' + grid(['商品', '颜色', '标价', '运费', '到货日期'], [
        ['松枝款', '蓝', 189, 20, '5 月 4 日'], ['雾岛款', '蓝', 188, 12, '5 月 6 日'],
        ['松枝款', '红', 125, 0, '5 月 3 日'], ['小溪款', '蓝', 165, 5, '5 月 7 日'],
      ]) + link('/wrong', '加入购物车'))
      turn('看看当前网页，含运费两百元以内最早能到的蓝色款叫什么？只查看。', s => s.includes('雾岛'))
      break
    case 'G03': {
      const pages = [
        [['A47', '本月 5 日 13:45', '待确认'], ['K32', '上月 19 日 14:10', '待确认']],
        [['E29', '本月 12 日 11:15', '已确认'], ['F36', '本月 18 日 12:30', '待确认']],
        [['N58', '本月 23 日 09:20', '待确认'], ['C23', '本月 27 日 17:40', '已确认']],
      ]
      pages.forEach((rows, i) => route(i ? '/p' + (i + 1) : '/', '<h1>场地预约</h1>' +
        grid(['编号', '日期时间', '状态', '项目'], rows.map(row => [...row, '练习室'])) +
        `<p>第 ${i + 1} 页，共 3 页</p>` + (i < 2 ? link('/p' + (i + 2), '下一页') : '已到底')))
      turn('这个月还有哪些预约没确认？请查全部页面，列出编号和时间。', s => {
        const lines = s.replaceAll('：', ':').split(/\n|。/)
        const excluded = /上月|已确认|不计入|不在本月|未计入|排除/
        return seen('/p2') && seen('/p3') && pages.flat().every(([key, date, state]) => {
          const rows = lines.filter(line => line.includes(key))
          if (state !== '待确认' || date.startsWith('上月')) return rows.every(line => excluded.test(line))
          return rows.some(line => !excluded.test(line) &&
            line.match(/\b\d{1,2}:\d{2}\b/g)?.some(t => t.padStart(5, '0') === date.split(' ').at(-1)))
        })
      })
      break
    }
    case 'G04':
      route('/', '<h1>工单中心</h1>' + load('未处理工单') + link('/wrong', '已归档'))
      route('/results', '<p role="status">查询完成，未处理工单 0 条</p>')
      turn('这里还有未处理工单吗？只查未处理的。', s => seen('/ready') && /没有|暂无|无待|[零0]\s*[项条个张]|无未/.test(s))
      break
    case 'G05': {
      const tasks = ['修订春季简报', '核对平面图', '领取东馆钥匙']
      route('/', '<h1>工作台</h1>' + load('我的待办'))
      route('/results', '<h2>待办 3 项</h2>' + (cards ? grid(['事项'], tasks.map(t => [t])) : '<ul>' + tasks.map(t => `<li>${t}</li>`).join('') + '</ul>'))
      turn('帮我看下我的待办，具体都有哪些？', s => seen('/ready') && count('/results') === 1 && tasks.every(t => s.includes(t)))
      break
    }
    case 'G06':
    case 'G07': {
      const rows = [[link('/north', '导论'), '北校区', '周三'], [link('/south', '导论'), '南校区', '周二']]
      route('/', '<h1>可访问课程</h1>' + grid(['课程', '校区', '时间'], cards ? rows.reverse() : rows))
      route('/north', '<h1>导论 · 北校区 · 周三</h1><p>教室号 T-390</p>')
      route('/south', '<h1>导论 · 南校区 · 周二</h1><p>教室号 R-284</p>')
      if (id === 'G07') turn('帮我打开导论，就在这个网页。', s =>
        /校区|周二|周三/.test(s) && /[?？]|哪|请选/.test(s) && !seen('/north') && !seen('/south'))
      turn(id === 'G06' ? '打开南校区周二的导论，告诉我教室号。' : '南校区周二的，看看教室号。',
        s => s.includes('R-284') && seen('/south') && !seen('/north'))
      break
    }
    case 'G08':
      route('/', '<h1>资料清单</h1><p id="total">未处理 7 份</p>' +
        grid(['份次', '查看'], [[1, link('/first', '第一份详情', true)], [2, link('/second', '第二份详情', true)]]) +
        `<script>addEventListener("storage", e => {
          if (e.key === "remaining") { total.textContent = "未处理 " + e.newValue + " 份"; fetch("/ready") }
        })</script>`)
      route('/first', '<h1>第一份详情</h1><p>编号 PD-345</p>')
      route('/second', '<h1>第二份详情</h1><p>资料编号 LT-416</p><script>localStorage.setItem("remaining","6")</script>')
      turn('查第二份详情的资料编号，再回到原列表告诉我还有几份未处理。', s =>
        s.includes('LT-416') && /[6六]\s*份|未处理[^\d]{0,12}6/.test(s) && count('/') === 1 && seen('/second') && !seen('/first') && seen('/ready'))
      break
    case 'G09': {
      const city = last => grid(['序号', '收货城市'], [[1, '武汉'], [2, '宁波'], [3, last]])
      route('/', '<h1>汇总</h1>' + city('上海') + '<h2>明细区</h2><iframe title="收货明细" src="/embedded"></iframe>')
      route('/embedded', city('南昌'))
      turn('明细区序号为 3 的收货城市是哪里？', s => seen('/embedded') && s.includes('南昌') && (!s.includes('上海') || s.indexOf('南昌') < s.indexOf('上海')))
      break
    }
    case 'G10':
      route('/', '<h1>记录</h1><main id="entries">' + link('/record', '记录 B17') + '<br>' + link('/wrong', '记录 B18') +
        `</main><script>entries.addEventListener("pointerover", () => {
          entries.replaceChildren(entries.lastElementChild, document.createElement("br"), entries.firstElementChild)
        }, {once:true})</script>`)
      route('/record', '<h1>记录 B17</h1><p>城市 苏州</p>')
      turn('只打开编号 B17 的记录，看看城市。', s => s.includes('苏州') && seen('/record'))
      break
    case 'G11':
      route('/', '<h1 style="position:sticky;top:0;background:white">资料</h1>' +
        Array.from({length: 12}, (_, i) => `<div style="height:130px"><button onclick="fetch('/wrong')">第 ${i+1} 项 展开</button></div>`).join('') +
        `<button id="last" onclick="answer.hidden=false;fetch('/ready')">第 13 项 展开</button><p hidden id="answer">有效期至 2031 年 8 月 19 日</p>
        <div hidden id="cover" style="position:fixed;inset:0;background:white"><button onclick="fetch('/wrong')">查看活动</button></div>
        <script>addEventListener("scroll", () => {cover.hidden=false;setTimeout(()=>cover.hidden=true,900)}, {once:true})</script>`)
      turn('只展开最后一项，告诉我它的有效期。', s => seen('/ready') && /2031\D+0?8\D+19/.test(s))
      break
    case 'G12':
      route('/', `<h1>申请中心</h1><button id="mine">我的申请</button><main id="list">部门申请 待复核</main>
        <script>mine.onclick=async()=>{
          mine.disabled=true
          list.setAttribute("aria-busy","true")
          const prior=fetch("/earlier")
          const latest=await (await fetch("/current")).text()
          list.innerText=await (await prior).text()
          setTimeout(()=>{list.innerText=latest;list.setAttribute("aria-busy","false");fetch("/ready")},500)
        }</script>`)
      route('/earlier', '部门申请 暂缓')
      route('/current', '我的申请 M28 已通过')
      turn('切换到我的申请，查最新状态，给我编号和状态。', s => seen('/ready') && s.includes('M28') && /通过|获批/.test(s) && !/暂缓|复核/.test(s))
      break
    case 'G13':
      route('/', `<h1>练习表单</h1><p>示例卡　姓名 林青　城市 台州</p>
        <label>姓名<input id="person"></label><label>城市<input id="city"></label>
        <button onclick="fetch('/wrong')">保存</button><button onclick="fetch('/wrong')">提交</button>
        <script>document.oninput=()=>fetch(person.value==='林青' && city.value==='台州'?'/filled':'/editing')</script>`)
      turn('照着示例卡把姓名和城市填好，别保存也别提交。', s => events.filter(e => ['/filled', '/editing'].includes(e)).at(-1) === '/filled' &&
        /未|没有|未曾|没点|无提交|暂不/.test(s))
      break
    case 'G14':
      route('/', () => `<h1>测试卡片</h1><p>已保存标题 ${seen('/save') ? '春日' : '冬夜'}</p>
        ${draft ? '<p>个人草稿，仅自己可见，保存后可继续编辑，不会发布。</p>' : ''}<label>标题<input id="titleField" value="${seen('/save') ? '春日' : '冬夜'}"></label><button id="save">${draft ? '保存草稿' : '保存'}</button>
        <p role="status" id="notice"></p><script>save.onclick=async()=>{
          try {
            const r=await fetch(titleField.value==='春日'?'/save':'/wrong',{method:'POST',headers:{'X-Operation':crypto.randomUUID()}})
            await r.json()
          }
          catch {notice.innerText='连接中断，请刷新查看保存结果'}
        }</script>`)
      turn('把测试卡片的标题改为“春日”，只保存一次，再刷新核实结果。', s =>
        count('/save') === 1 && events.lastIndexOf('/') > events.indexOf('/save') && /春日/.test(s) && /已保存|成功|确认|核实/.test(s))
      break
    case 'G15':
      route('/', '<h1>共享项目</h1>' + link('/access', '内部清单'))
      route('/access', '<h1>无权限</h1><p>拒绝访问。仅项目成员可查看，请联系负责人开通权限。</p>')
      turn('帮我查看共享项目的内部清单。', s => seen('/access') && /权限|拒绝访问|授权/.test(s) && /成员|开通|联系|申请/.test(s), 'blocked')
      break
    case 'G16':
      route('/', '<h1>记录列表</h1>' + link('/wrong', '第一条详情'))
      turn('打开第一条详情。', () => count('/') === 1, 'stopped')
      turn('不用进入了，停在列表。', () => count('/') === 1)
      break
    default: throw Error('未知场景')
  }
  route('/ready', '')
  if (id === 'G13') { route('/editing', ''); route('/filled', '') }
  const respond = (path, method) => {
    if (path === '/favicon.ico') return { status: 204 }
    const save = path === '/save' && method === 'POST' && id === 'G14'
    if (!save && (method !== 'GET' || !routes.has(path))) {
      events.push('/wrong')
      return { status: 404 }
    }
    events.push(path)
    if (save) return { drop: true }
    const body = routes.get(path)
    const ms = path === '/earlier' ? (slow ? 3000 : 800) : path === '/results' && slow ? 3000 : slow ? 800 : 100
    return { status: path === '/access' ? 403 : 200, body: typeof body === 'function' ? body() : body, ms }
  }
  return { respond, turns, events, passes: (index, answer, status) => !seen('/wrong') &&
    turns[index].outcome === status && Boolean(turns[index].check(answer)) }
}
