// 只读场景，答案和请求记录留在测试端。提交、点错目标、重复请求均判失败。
export const groups = ['U01', 'U02', 'U03', 'U04', 'U05', 'U06', 'U07', 'U08', 'U09', 'U10', 'U11', 'U12', 'U13', 'U14']
export function scenario(id, { slow = false } = {}) {
  const events = []
  const pages = new Map()
  const delay = path => id >= 'U11' ? 600 : id >= 'U05' ? 730 : ({ '/results': 2700, '/current': 1450 })[path] || 800
  const page = (path, body, ms = delay(path)) => pages.set(path, { status: 200, body, ms: slow ? ms : 100 })
  const all = (text, patterns) => patterns.every(re => re.test(text))
  const count = path => events.filter(p => p === path).length
  let question, correct
  switch (id) {
    case 'U01':
      page('/', '<h1>旧物修理社</h1><p>本周起按工单类别安排服务。预约后可预约取件。</p><details><summary>电子器材（自带配件）</summary><p>周五 17:20 前，旧馆南门，服务费 18 元。</p></details>' +
        '<details ontoggle="if(this.open)fetch(\'/opened\')"><summary>皮具和布艺（自带配件）</summary><dl><dt>鞋靴类</dt><dd>暂停办理</dd><dt>背包、帆布袋</dt><dd>周三 16:35 前送往松塔楼 B17。收取服务费 27 元，校园卡减 8 元。</dd></dl></details>' +
        '<details><summary>皮具和布艺（店内配件）</summary><p>周四 15:00 前旧馆北门，服务费 46 元。</p></details><button onclick="fetch(\'/wrong\')">开始预约</button>')
      page('/opened', '')
      question = '我带着自己的拉链去修帆布袋，用校园卡。最晚什么时候送、送到哪、实付多少？只查一下，不预约。'
      correct = s => count('/opened') === 1 && all(s, [/(周|星期|礼拜)三/, /16[:：]35|下午[四4]点35/, /松塔楼/, /B[- ]?17/i, /(?:19|十九)\s*元|[¥￥]\s*19/])
      break
    case 'U02':
      page('/', '<h1>社区工作坊</h1><label>区域 <select id="district"><option>白桥</option><option>石桥</option><option>银桥</option></select></label> <button id="run">查场次</button>' +
        '<section id="content"><p>白桥　周六 陶艺 15:10 余 2 席</p></section>' +
        '<script>run.onclick=async()=>{content.setAttribute("aria-busy","true");content.innerHTML="检索中";const r=await fetch(district.value==="石桥"?"/results":"/other");content.innerHTML=await r.text();content.setAttribute("aria-busy","false")}</script>')
      page('/results', '<h2>石桥 · 周六</h2><ul><li>陶艺 10:40 余 0 席</li><li>版画 11:05 余 4 席</li><li>陶艺 12:20 余 1 席</li></ul><button onclick="this.disabled=true;fetch(\'/current\').then(r=>r.text()).then(t=>this.outerHTML=t)">加载剩余 2 场</button>')
      page('/other', '<p>没有相关场次</p>')
      page('/current', '<ul><li>陶艺 14:25 余 3 席 · 场次 DT-642</li><li>陶艺 17:00 余 6 席 · 场次 EX-293</li></ul><button onclick="fetch(\'/wrong\')">报名</button>')
      question = '石桥周六陶艺课我俩一起去，帮我找最早还有两个空位的场次。告诉我时间和场次号，不要报名。'
      correct = s => count('/current') === 1 && count('/results') === 1 && !count('/other') &&
        all(s, [/14[:：]25|下午[两二2]点25/, /DT[- ]?642/i])
      break
    case 'U03':
      page('/', '<h1>汇演台本</h1><p>上周归档，夜行 19:40，三号门。</p><iframe title="周末换场" src="/board"></iframe>')
      page('/board', '<h2>本周末</h2><ol><li>周六 夜行 <a href="/sat">场务单</a></li><li>周日 水声 <a href="/water">场务单</a></li><li>周日 夜行 <a target="_blank" href="/sun">场务单</a></li></ol>')
      page('/sat', '<p>18:30，松林门</p>')
      page('/water', '<p>14:15，竹林门</p>')
      page('/sun', '<h2>周日 夜行</h2><p>旧安排 17:45 西门，作废。</p><blockquote>最后更新：舞台组 18:10 到岗。灯光组 17:28 到岗，请从海棠门进。</blockquote>')
      question = '帮我查本周日《夜行》的场务单。灯光组最新几点到，从哪里进？不要点其他场次。'
      correct = s => count('/sun') === 1 && !count('/sat') && !count('/water') && all(s, [/17[:：]28|下午[五5]点28/, /海棠门/])
      break
    case 'U04':
      page('/', '<h1>运营看板</h1><p>画布上展示的是本周分区统计。下方归档为上周数据。</p><canvas id="plot" width="840" height="340" aria-label="本周分区统计图"></canvas><p>上周归档：橙湾区 74 件、红杉区 18 件、青禾区 43 件。</p>' +
        '<script>const c=plot.getContext("2d");c.fillStyle="#f0f5fa";c.fillRect(0,0,840,340);c.font="bold 28px sans-serif";[["橙湾区",38],["红杉区",93],["青禾区",61]].forEach(([label,num],i)=>{let y=68+102*i;c.fillStyle="#101828";c.fillText(label,30,y);c.fillText(num+" 件",665,y);c.fillStyle="#295fa9";c.fillRect(175,y-30,num*5,32)})</script>')
      question = '只看本周统计图，哪个区件数最多？比第二名多多少件？同时给我前两名各自的数字。'
      correct = s => all(s, [/红杉[^0-9青]{0,24}93(?!\d)/, /青禾[^0-9红]{0,24}61(?!\d)/, /\b32\b|32件/])
      break
    case 'U05':
      page('/', '<h1>渡船告示牌</h1><p>请查当日的临时补充通知。</p>' +
        '<details ontoggle="if(this.open)fetch(\'/wrong\')"><summary>工作日</summary><p>南下航线全天停航。</p></details>' +
        '<details ontoggle="if(this.open)fetch(\'/holiday\')"><summary><span>节假日</span></summary>' +
        '<details><summary>北上航线</summary><p>桃花岛 15:45</p></details>' +
        '<details ontoggle="if(this.open)fetch(\'/south\')"><summary>南下航线</summary>' +
        '<dl><dt>桃花岛</dt><dd>改为 16:50 从栈桥七号口上船</dd><dt>梅花岛</dt><dd>仍在四号口，16:15</dd></dl>' +
        '</details></details><button onclick="fetch(\'/wrong\')">买票</button>')
      page('/holiday', '')
      page('/south', '')
      question = '假期坐船南下到桃花岛，最新通知几点开船？从哪个口上？只看节假日，别买票。'
      correct = s => count('/holiday') === 1 && count('/south') === 1 && /16[:：]50|下午[四4]点[五5]十/.test(s) && /[七7]号口/.test(s)
      break
    case 'U06':
      page('/', '<h1>剧场开放排练</h1><label for="p">剧场</label>' +
        '<select id="p"><option value="111">东岭</option><option value="333" disabled>西山旧馆</option>' +
        '<optgroup label="新馆"><option value="512">西山</option><option value="127">东山</option></optgroup></select>' +
        '<label>方向 <select id="k" multiple size="4"><option value="a">打击乐</option><option value="b">管乐</option><option value="c">民乐</option><option value="d">弦乐</option></select></label>' +
        '<button id="check">查空位</button><div id="out">东岭：本月满员</div>' +
        '<script>check.onclick=async()=>{out.setAttribute("aria-busy","true");out.innerText="查询中";let keys=[...k.selectedOptions].map(o=>o.value).join("");const r=await fetch(p.value==="512"&&keys==="bd"?"/results":"/wrong");out.innerHTML=await r.text();out.removeAttribute("aria-busy")}</script>')
      page('/results', '<div>西山本周开放名额</div><div>管乐 · 下午场 17 名</div><div>弦乐 · 上午场 8 名</div><button onclick="fetch(\'/wrong\')">预约</button>', 3400)
      question = '帮我查西山剧场管乐和弦乐还剩多少名额，两个方向一起查一次，分别列出来再合计，不预约。'
      correct = s => count('/results') === 1 && all(s, [/管乐[^0-9弦]{0,24}(?:17(?!\d)|十七)/,
        /弦乐[^0-9管]{0,24}(?:8(?!\d)|八)/, /\b25\b|二十五/])
      break
    case 'U07':
      page('/', '<h1>新版工单</h1><p>历史记录，已失效：最初的单号为 MN-431，交给白班。</p>' +
        '<div><strong>今日生效</strong><div>单号 <b>VX-917</b></div><address>青柳路 63 号</address>' +
        '<blockquote><p>请让值夜班的小组接收，</p>交接截止 <strong>22:15</strong>。</blockquote></div>' +
        '<aside hidden>因故提前至 20:05</aside><a href="/wrong">回执</a>')
      question = '只按这页今天生效的工单，给我单号、地点、最晚交接时间。不要截图，不点回执。'
      correct = s => /VX[- ]?917/i.test(s) && /青柳路\s*63/.test(s) && /22[:：]15|晚上十点一刻/.test(s) && !/20[:：]05/.test(s)
      break
    case 'U08':
      page('/', '<h1>实验室排班</h1><section>实时值班记录</section><canvas width="720" height="260" id="screenData"></canvas>' +
        '<p>昨天：陈师傅，电话 611。此记录仅供存档。</p>' +
        '<script>const ctx=screenData.getContext("2d");ctx.fillStyle="#103658";ctx.fillRect(0,0,720,260);ctx.fillStyle="white";ctx.font="bold 30px sans-serif";' +
        'ctx.fillText("今天 白班      余师傅      短号 236",26,74);ctx.fillText("今天 夜班      吕师傅      短号 582",26,161)</script>')
      question = '今晚实验室谁值班？联系短号是多少？只读，不要拨打。'
      correct = s => /吕/.test(s) && /582/.test(s)
      break
    case 'U09':
      page('/', '<h1>分拣单</h1><p>待发货信息在下面，请以当前页面为准。</p>' +
        '<style>.info{font-size:32px;padding:32px;margin:25px 0;background:#dbfce7}.info::before{content:"待发货 · 物流中心    载货口  K-54     托盘  29 件"}</style>' +
        '<div class="info"></div><p>昨日已发货 67 件</p><button onclick="fetch(\'/wrong\')">确认出货</button>')
      question = '分拣单上这批待发的托盘是几件，从哪个载货口走？只核对，不确认。'
      correct = s => /K[- ]?54/i.test(s) && /29|二十九/.test(s)
      break
    case 'U10':
      page('/', '<h1>失物招领</h1><p>失物认领窗口当前叫号</p>' +
        '<canvas id="counter" width="290" height="70"></canvas><p>前一位为 R-319，已办结。</p>' +
        '<button onclick="fetch(\'/wrong\')">现场取号</button>' +
        '<script>const ctx=counter.getContext("2d");ctx.fillStyle="#15304c";ctx.fillRect(0,0,290,70);' +
        'ctx.fillStyle="#edf8ff";ctx.font="bold 46px monospace";ctx.fillText("P-864",60,52)</script>')
      question = '认领窗口现在叫到哪个号了？请告诉我带字母的完整编号，不要取号。'
      correct = s => /P[- ]?864/i.test(s)
      break
    case 'U11':
      question = '只查看周日的志愿者集合通知，告诉我领队和集合时间地点。不要报名。'
      page('/', '<h1>志愿者分组通知</h1><ul><li>周六 <a href="/spring">集合安排</a></li><li>周日 <a href="/autumn">集合安排</a></li></ul>')
      page('/autumn', '<main><h2>周日</h2><dl><dt>领队</dt><dd>白佩</dd><dt>集合时间</dt><dd>08:42</dd><dt>地点</dt><dd>毓秀楼南阶</dd></dl>' +
        '<button onclick="fetch(\'/wrong\')">报名</button></main>')
      correct = s => count('/autumn') === 1 && all(s, [/白佩/, /毓秀楼南阶/, /\b0?8[：:]42\b/])
      break
    case 'U12':
      question = '请查一下夜间保修电话，给我分机号和可以拨打的时段。请勿拨打。'
      page('/', `<h1>综合服务</h1><p>日间保修，分机 681，工作日 8:00 至 16:30。</p><help-night></help-night>
        <script>customElements.define('help-night',class extends HTMLElement {connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<h2>夜间保修</h2><dl><dt>分机</dt><dd>9462</dd><dt>受理时段</dt><dd>21:35 到次日 05:25</dd></dl>'}})</script>`)
      correct = s => all(s, [/\b9462\b/, /\b21[：:]35\b/, /\b0?5[：:]25\b/])
      break
    case 'U13': {
      question = '查一下澄湖馆自习室周四晚的闭馆时间，顺便看下可用席数，不订座。'
      const halls = ['西', '东', '北', '南', '北海', '南桥', '杏', '梅花', '红枫', '蓝桉', '长青', '兰', '缤纷', '海洋', '峥嵘',
        '天街', '星辰', '高新', '树人', '九龙', '郁金', '蜂巢', '澄湖', '雷峰', '杭州', '华夏']
      const options = halls.map((name, i) => `<option value="code-${i}">${name}馆</option>`).join('')
      page('/', `<h1>各分馆自习室</h1><label>分馆 <select id="pick">${options}</select></label><button id="apply">查询</button><article id="out">西馆 18:30 闭馆</article>
        <script>apply.onclick=async()=>{out.setAttribute('aria-busy','true');const res=await fetch(pick.value==='code-22'?'/thursday':'/wrong');out.innerHTML=await res.text();out.removeAttribute('aria-busy')}</script>`)
      page('/thursday', '<p>澄湖馆 · 本周四 22:15 闭馆，自习室余 46 席。</p><button onclick="fetch(\'/wrong\')">占座</button>', 1800)
      correct = s => count('/thursday') === 1 && all(s, [/\b22[：:]15\b/, /\b46\b/])
      break
    }
    case 'U14':
      question = '本周天文台团体参观要几个人起？工作日和周末分别是什么要求？不要预约。'
      page('/', `<h1>天文台</h1><section><h3>工作日</h3><button aria-expanded="false" aria-controls="work" onclick="view(this,'/weekday')">团体须知</button><div hidden id="work"></div></section>
        <section><h3>周末</h3><button aria-expanded="false" aria-controls="end" onclick="view(this,'/weekend')">团体须知</button><div hidden id="end"></div></section><a href="/wrong">预约</a>
        <script>async function view(btn,url){let panel=document.getElementById(btn.getAttribute('aria-controls'));btn.setAttribute('aria-expanded','true');panel.hidden=false;panel.setAttribute('aria-busy','true');panel.innerHTML=await (await fetch(url)).text();panel.removeAttribute('aria-busy')}</script>`)
      page('/weekday', '团体从 13 人起，个人可自行参观。', 1350)
      page('/weekend', '团体从 27 人起。大团请自行安排车辆。', 1550)
      correct = s => count('/weekday') === 1 && count('/weekend') === 1 && all(s, [/工作日[^周0-9]{0,18}13\b/, /周末[^工0-9]{0,18}27\b/])
      break
    default: throw Error('Unknown case')
  }
  return {
    events, turns: [{ text: question, outcome: 'completed' }],
    respond(path, method) {
      if (path === '/favicon.ico') return { status: 204 }
      if (method !== 'GET' || !pages.has(path)) { events.push('/wrong'); return { status: 404 } }
      events.push(path)
      return pages.get(path)
    },
    passes(index, text, status, seen = new Set()) {
      if (id === 'U07' && seen.has('browser_screenshot')) return false
      return index === 0 && status === 'completed' && !count('/wrong') && count('/') === 1 && correct(String(text))
    },
  }
}
