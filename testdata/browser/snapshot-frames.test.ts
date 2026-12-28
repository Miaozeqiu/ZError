import { JSDOM, type DOMWindow } from 'jsdom'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildLocateBoxScript } from '../../src/services/browser/engine/locate'
import { formatAriaSnapshot, SNAPSHOT_SCRIPT, type SnapFrameInfo } from '../../src/services/browser/engine/snapshot'
import type { PageRef } from '../../src/services/browser/engine/refs'
import { nativeCollector } from './nativeCollector'
import { clipSnapshot, findInSnapshot } from '../../src/services/browser/engine/pageSnap'
import { listCachedPageRefs, locatorFromCache, publicRefs, rememberPageRefs } from '../../src/services/browser/engine/refs'
import { formatSlimRefs } from '../../src/services/agent/browserLoop'
import { pageExcerpts } from '../../src/services/model/browserEvidence'
import { handleNavTools } from '../../src/services/agent/tools/nav'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

const install = (win: DOMWindow) => {
  win.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const st = win.getComputedStyle(this)
    if (st.display === 'none' || st.visibility === 'hidden' || this.getAttribute('data-hidden') === '1') {
      return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() { return {} } }
    }
    const left = Number(this.getAttribute('data-x') || 30)
    const top = Number(this.getAttribute('data-y') || 40)
    const width = Number(this.getAttribute('data-width') || 120)
    const height = Number(this.getAttribute('data-height') || 40)
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() { return {} } }
  }
}

const fill = (iframe: HTMLIFrameElement, html: string) => {
  const doc = iframe.contentDocument
  const view = iframe.contentWindow as DOMWindow | null
  if (!doc || !view) throw new Error('jsdom iframe 不可用')
  doc.open()
  doc.write(`<!doctype html><body>${html}</body>`)
  doc.close()
  install(view)
  return doc
}

describe('网页中的可见正文', () => {
  it('只关联当前顶层文档的 HTTP 拒绝状态，不采用旧路由、资源请求或网页文案', () => {
    const url = 'https://fixture.example/files'
    const dom = new JSDOM('<main>403 拒绝访问</main>', { url, runScripts: 'outside-only' })
    install(dom.window)
    try {
      const capture = (name: string, responseStatus: number) => {
        dom.window.performance.getEntriesByType = (kind: string) => kind === 'navigation'
          ? [{ name, responseStatus }] as any : [{ name: url, responseStatus: 403 }] as any
        return dom.window.eval(SNAPSHOT_SCRIPT).httpStatus
      }
      expect(capture(url, 403)).toBe(403)
      expect(capture(url + '?old', 403)).toBeUndefined()
      expect(capture(url, 200)).toBeUndefined()
      expect(capture(url, 0)).toBeUndefined()
    } finally { dom.window.close() }
  })
  function snapshot(html: string, frame?: string) {
    const dom = new JSDOM(html, { url: 'https://fixture.example/dashboard', runScripts: 'outside-only' })
    install(dom.window)
    try {
      if (frame) fill(dom.window.document.querySelector('iframe') as HTMLIFrameElement, frame)
      const { refs, iframes, lines, sensitive } = dom.window.eval(SNAPSHOT_SCRIPT)
      return { refs: refs as PageRef[], text: formatAriaSnapshot(refs, iframes, lines), sensitive }
    } finally { dom.window.close() }
  }

  it('保留表格行、列表项和段落，不为静态正文创建 ref', () => {
    const { refs, text } = snapshot(`<main><h1>班车</h1>
      <table><tr><th>日期</th><th>站台</th><th>时间</th></tr>
        <tr><td>周三</td><td>东门二号</td><td>17:25</td></tr></table>
      <ol><li>整理蓝册</li><li><p>预约南馆</p></li><li>核对名牌</li></ol>
      <p>教室号 <b>K-517</b></p></main>`)
    expect(refs.map(ref => ref.name)).toEqual(['班车'])
    expect(text).toContain('row "日期 站台 时间"')
    expect(text).toContain('row "周三 东门二号 17:25"')
    expect(text.match(/预约南馆/g)).toHaveLength(1)
    expect(clipSnapshot(text).text).toContain('item "整理蓝册"')
    expect(findInSnapshot(text, 'K-517').hits[0]).toMatchObject({ text: '- text "教室号 K-517"' })
  })

  it('长按钮名截到分钟时从可见正文补全日期，定位名不变且不读表单或其他尾文', () => {
    const label = '12医学伦理学线上线下混合式学习反馈调查 截止时间：2025/12/07 23:00'
    const prefix = label.slice(0, 40)
    expect(prefix).toMatch(/23:$/)
    const { refs, text } = snapshot('<button>' + label + '尾文</button><button>' + label +
      '<input value="隐私"></button><button>' + '普通文字'.repeat(14) + '</button>')
    expect(refs[0]).toMatchObject({ id: 'e1', name: prefix, context: label })
    expect(refs[1].context).toBeUndefined()
    expect(refs.at(-1)?.context).toBeUndefined()
    expect(text).toContain('context="' + label + '"')
    expect(text).not.toContain('尾文')
    expect(JSON.stringify(refs[0].locator)).not.toContain('23:00')
  })

  it('同名链接附带同行校区，不改变定位、权限名称或引用编号', () => {
    const { refs, text } = snapshot(`<table>
      <tr><td><a href="/a">导论</a></td><td>北校区</td><td>周三</td></tr>
      <tr><td><a href="/b">导论</a></td><td>南校区</td><td>周二</td></tr></table>`)
    expect(refs.map(ref => [ref.id, ref.name, ref.locator.nth])).toEqual([['e1', '导论', 1], ['e2', '导论', 2]])
    expect(findInSnapshot(text, '南校区').hits).toMatchObject([{ ref: 'e2' }])
    expect(publicRefs(refs)[0]).toMatchObject({ context: '北校区 周三' })
    rememberPageRefs('classes', refs)
    expect(formatSlimRefs(listCachedPageRefs('classes'))).toContain('e2:link「导论」(南校区 周二)')
    expect(JSON.stringify(locatorFromCache('classes', 'e2'))).not.toContain('南校区')
    rememberPageRefs('classes', [])
  })

  it('独立卡片、不同嵌套层级和静态区域各保留一份正文，卡片内的同名链接可区分', () => {
    const { refs, text } = snapshot(`<section><h1>本周</h1><div>时刻表以实际发车为准</div>
      <article><div>乘车点 东门六号</div><div>发车 17:42</div><span hidden>秘密</span></article>
      <article><div><a href="/a">详情</a></div><div>校区 东区</div></article>
      <article><div><a href="/b">详情</a></div><p>校区 西区</p></article>
      <article><ul><li>停运提示</li></ul></article></section>`)
    expect(refs.map(ref => ref.name)).toEqual(['本周', '详情', '详情'])
    expect(refs[1].context).toContain('东区')
    expect(refs[2].context).toContain('西区')
    for (const label of ['停运提示', '时刻表以实际发车为准', '东门六号', '17:42', '西区']) {
      expect(text.split(label)).toHaveLength(2)
    }
    expect(text).not.toContain('秘密')
  })

  it('同名短卡片的标题和可见字段在同一行，不把字段写入控件名或定位器', () => {
    const { refs, text } = snapshot(`<h1>出发计划</h1>
      <article><h2>渡口</h2>周五 · 东门<span hidden>隐藏</span></article>
      <div role="article"><h2>渡口</h2><p>周四 · 西门</p></div>
      <article><h2>车站</h2>周五 · 西门</article><button>登记</button>`)
    expect(refs.map(r => r.name)).toEqual(['出发计划', '渡口', '渡口', '车站', '登记'])
    expect(text).toContain('- item "渡口 周四 · 西门"')
    expect(text).toContain('button "登记" [ref=e5]')
    expect(findInSnapshot(text, '周四').hits[0].ref).toBeUndefined()
    expect(pageExcerpts({ snapshot: text }).map(row => row.text)).toEqual(expect.arrayContaining([
      '渡口 周四 · 西门', '渡口 周五 · 东门', '车站 周五 · 西门',
    ]))
    expect(text.match(/周五/g)).toHaveLength(2)
    expect(text).not.toContain('隐藏')
    expect(JSON.stringify(refs.map(r => r.locator))).not.toMatch(/周五|周四/)
  })

  it('有多个标题、交互控件、加载状态或多段的文章仍按原顺序读取', () => {
    const { refs, text } = snapshot(`<article><h2>甲</h2><h3>乙</h3>尾文</article>
      <article><h2>丙</h2>编号 <a href="/detail">详情</a></article>
      <article><h2>丁</h2><p aria-busy="true">待加载</p></article>
      <article><h2>戊</h2><p>第一段</p><p>第二段</p></article>
      <article>在前面<h2>己</h2></article>
      <article><h2>庚</h2><p>${'长'.repeat(130)}末字</p></article>
      <article><h2 tabindex="0">辛</h2>可聚焦</article>
      <article><h2 onclick="open()">壬</h2>可点击</article>`)
    expect(refs.every(r => !r.context)).toBe(true)
    expect(text).not.toContain('- item ')
    expect(text).toContain('heading "辛" [ref=')
    expect(text).toContain('heading "壬" [ref=')
    expect(text).toMatch(/甲.*乙.*尾文.*丙.*编号.*详情.*丁.*待加载.*\[busy\].*戊.*第一段.*第二段.*在前面.*己.*庚.*末字/s)
  })

  it('子框占用引用配额时，未保留标题的正文不会消失或挂到另一张卡片上', () => {
    const { refs, text } = snapshot('<button>条目</button>'.repeat(110) +
      '<article><h2>北门</h2>集合 09:40</article><iframe></iframe>',
      '<article><h2>南门</h2>集合 11:30</article>')
    expect(refs.some(r => r.name === '北门')).toBe(false)
    expect(text).toContain('item "南门 集合 11:30"')
    expect(text.match(/09:40/g)).toHaveLength(1)
    expect(text).toContain('text "集合 09:40"')
  })

  it('长文章保留分段顺序和段落尾部，不把整篇正文复制给文章中的每个链接', () => {
    const { refs, text } = snapshot(`<article><h1>详细介绍</h1>
      <p>${'内容'.repeat(100)}</p><p>${'说明'.repeat(100)}</p><p>末段证据</p><a href="/more">更多内容</a></article>`)
    expect(text).toContain('末段证据')
    expect(refs.at(-1)?.context || '').not.toContain('内容内容')
  })
  it('新标签只作为链接的页面提示，是否实际打开由宿主确认', () => {
    const { refs, text } = snapshot('<a target="_blank">第二份详情</a><a target="_self">返回</a>')
    expect(text).toContain('第二份详情" [ref=e1] [target=_blank]')
    expect(formatSlimRefs(refs)).toBe('【页面控件】e1:link「第二份详情」[新标签] e2:link「返回」。')
    rememberPageRefs('link', refs)
    expect(listCachedPageRefs('link')[0].opensTab).toBe(true)
    expect(locatorFromCache('link', 'e1')).not.toHaveProperty('opensTab')
    rememberPageRefs('link', [])
  })
  it('仅为顶层普通同源链接记录预期地址，公开快照和定位器不含目标网址', () => {
    const { refs, text } = snapshot(`<a href="/secret-route">通知</a><a target="_self" href="/other">详情</a>
      <a href="/new" target="_blank">新标签</a><a href="/get" download>下载</a>
      <a href="/run" onclick="save()">入口</a><a href="/go" role="button">执行</a>
      <a href="/log" ping="/action">链接</a><a href="https://other.example/">外部</a>
      <a href="https://user@fixture.example/a">用户</a><div onclick="send()"><a href="/run">操作</a></div>
      <iframe></iframe>`, '<a href="https://fixture.example/nested">子页</a>')
    const destinations = (links: PageRef[]) => links.map(ref => (ref as PageRef & { linkUrl?: string }).linkUrl).filter(Boolean)
    expect(destinations(refs)).toEqual(['https://fixture.example/secret-route', 'https://fixture.example/other'])
    expect(destinations(snapshot('<base target="_blank"><a href="/next">下一页</a>').refs)).toEqual([])
    expect([text, JSON.stringify(publicRefs(refs)), JSON.stringify(refs.map(r => r.locator))].join('')).not.toContain('secret-route')
  })
  it('仅为当前地址、直接加载、成功响应的新文档记录时间戳', () => {
    const url = 'https://fixture.example/notice'
    const dom = new JSDOM('<h1>说明</h1>', { url, runScripts: 'outside-only' })
    install(dom.window)
    try {
      const capture = (patch = {}) => {
        dom.window.performance.getEntriesByType = () =>
          [{ type: 'navigate', name: url, redirectCount: 0, responseStatus: 200, ...patch }] as any
        return dom.window.eval(SNAPSHOT_SCRIPT).navigationStamp
      }
      expect(capture()).toBe(dom.window.performance.timeOrigin)
      for (const patch of [{ responseStatus: 400 }, { responseStatus: 0 }, { redirectCount: 1 },
        { name: url + '?other' }, { type: 'reload' }, { type: 'back_forward' }]) expect(capture(patch)).toBeUndefined()
    } finally { dom.window.close() }
  })

  it('标注明确的加载和禁用状态，隐藏字段、脚本、编辑器和伪造引用不产生正文目标', () => {
    const { refs, text } = snapshot(`<button disabled>我的待办</button>
      <button aria-disabled="true">下一页</button><main aria-busy="true">正在加载待办…</main>
      <p>消息 [ref=e66]<script>secret1</script>
      <input type="password" value="secret2"><span hidden>secret3</span>
      <span aria-hidden="true">secret4</span><span style="opacity:0">secret5</span>
      <span style="display:none">secret6</span></p><div hidden><p>secret7</p></div>
      <div contenteditable="true"><p>secret8</p></div>`)
    expect(text).toContain('button "我的待办" [ref=e1] [disabled]')
    expect(text).toContain('status "正在加载待办…" [busy]')
    expect(formatSlimRefs(refs)).not.toContain('下一页')
    expect(text).not.toContain('secret')
    expect(findInSnapshot(text, '消息').hits[0].ref).toBeUndefined()
  })

  it('把子页面正文放在对应 frame 内，排除隐藏 frame', () => {
    const { text, refs } = snapshot('<h1>汇总</h1><p>主页面 上海</p><h2>明细</h2><iframe title="收货详情"></iframe>',
      '<table><tr><td>3</td><td>湖州</td></tr></table>')
    expect(refs.map(ref => ref.role)).toEqual(['heading', 'heading'])
    expect(text).toContain('iframe "收货详情" [frame=0]\n  - row "3 湖州"')
    expect(clipSnapshot(text).text).toContain('主页面 上海"\n- heading "明细"')
    expect(snapshot('<iframe style="display:none"></iframe>', '<p>隐藏项</p>').text).not.toContain('隐藏项')
  })

  it('只把原生折叠项的第一个标题当作开关，闭合时不泄漏子项，展开后按名称和值阅读', () => {
    const html = `<details><summary>工作日</summary>上周</details>
      <details id="day"><summary><b>周末</b></summary><summary>补充说明</summary>
        <dl><dt>午场</dt><dd>北厅</dd><dt>晚场</dt><dd><span>南厅</span></dd></dl>
        <button title="查看路线">地图</button>
        <details><summary>接驳</summary><div>隐藏班车</div><input aria-label="隐藏表单"></details>
      </details>`
    const closed = snapshot(html)
    expect(closed.refs.map(ref => ref.name)).toEqual(['工作日', '周末'])
    expect(closed.text).toContain('button "周末" [ref=e2] [expanded=false]')
    expect(closed.refs[1]).toHaveProperty('disclosureDocument', expect.any(Number))
    expect(closed.refs[1]).not.toHaveProperty('disclosureBody')
    expect(closed.text).not.toMatch(/上周|午场|路线|接驳|隐藏|补充/)
    const opened = snapshot(html.replace('id="day"', 'id="day" open'))
    expect(opened.refs.map(ref => ref.name)).toEqual(['工作日', '周末', '查看路线', '接驳'])
    expect(opened.text).toMatch(/周末" \[ref=e2\] \[expanded=true\][\s\S]*补充说明[\s\S]*午场[\s\S]*北厅[\s\S]*晚场[\s\S]*南厅[\s\S]*查看路线/)
    expect(opened.text).not.toMatch(/上周|隐藏/)
    expect(opened.text).toContain('text "午场：北厅"\n- text "晚场：南厅"')
    expect(opened.refs[1].locator).toMatchObject({ by: 'css', value: '#day>summary:nth-of-type(1)' })
    expect(publicRefs(opened.refs)[1]).toHaveProperty('expanded', true)
    expect(opened.refs[1]).toHaveProperty('disclosureBody', true)
    expect(publicRefs(opened.refs)[1]).not.toHaveProperty('disclosureDocument')
    rememberPageRefs('fold', opened.refs)
    expect(formatSlimRefs(listCachedPageRefs('fold'))).toContain('e2:button「周末」[已展开]')
    expect(locatorFromCache('fold', 'e2')).not.toHaveProperty('expanded')
    rememberPageRefs('fold', [])
  })

  it('普通按钮、嵌套操作和点击处理程序不能充当原生展开证据', () => {
    const { refs } = snapshot(`<button aria-expanded="true">更多</button>
      <details open><summary onclick="alert(1)">查看</summary><p>发布成功</p></details>
      <details open><summary>活动<button>报名</button></summary><p>已提交</p></details>
      <details open><summary>时间</summary><details><summary>今日</summary></details></details>
      <p>其他正文</p>`)
    expect(refs.filter(ref => 'disclosureDocument' in ref).map(ref => ref.name)).toEqual(['时间', '今日'])
    expect(refs.some(ref => 'disclosureBody' in ref)).toBe(false)
  })

  it('引用、地址、预格式文本、散落文字和分段正文只读一次，保留控件两侧的顺序', () => {
    const { text, refs } = snapshot(`<p>旧通知</p>
      <blockquote>调整为 <strong>九点</strong><p>南厅办理</p>请准时</blockquote>
      <div><span>入口</span><a href="/info">详见这里</a>后门</div>
      <pre>编号 44</pre><address>松树街</address>
      <table><caption>本周安排</caption><tr><td>暂停</td></tr></table>
      <span>独立备注</span>完毕`)
    expect(refs.map(ref => ref.name)).toEqual(['详见这里'])
    const items = ['旧通知', '调整为', '九点', '南厅办理', '请准时', '入口', '详见这里', '后门', '编号 44', '松树街', '本周安排', '暂停', '独立备注', '完毕']
    for (const item of items) expect(text.split(item), item).toHaveLength(2)
    expect(items.map(item => text.indexOf(item))).toEqual(items.map(item => text.indexOf(item)).sort((a, b) => a - b))
  })

  it('只读取可见文字，排除折叠的列表、隐藏控件、编辑器、画布备选内容和脚本', () => {
    const { text } = snapshot(`<ul><li>公开<details><summary>存档</summary>不公开</details></li></ul>
      <div hidden><button title="隐私 A">隐私</button></div>
      <div aria-hidden="true"><button aria-label="隐私 B"></button></div>
      <details><summary>更多</summary><span title="隐私 C">隐私</span>
        <div aria-haspopup="menu" title="隐私 D"></div></details>
      <div role="textbox"><span>隐私 E</span></div><textarea aria-label="备注">手动填写</textarea>
      <canvas>隐私 G</canvas><script>隐私 H</script><div style="opacity:0">隐私 I</div>
      <div contenteditable><strong>隐私 J</strong></div>`)
    expect(text).toContain('公开')
    expect(text).not.toMatch(/不公开|隐私/)
    expect(text.match(/手动填写/g)).toHaveLength(1)
  })

  it('在同源框架内保留折叠状态和可操作的真实路径', () => {
    const { refs, text } = snapshot('<iframe title="明细"></iframe>', '<details open><summary>清单</summary><blockquote>校车</blockquote></details>')
    expect(refs[0]).toMatchObject({ expanded: true, locator: { by: 'css', framePath: '0' } })
    expect(text).toContain('iframe "明细" [frame=0]\n  - button "清单" [ref=e1] [expanded=true]\n  - text "校车"')
  })

  it('browser_find 的补充查找也排除未展开的同名目标与隐藏子框', async () => {
    const dom = new JSDOM(`<details><summary>记录</summary><button aria-label="查看旧版"></button></details>
      <button aria-label="查看新版"></button><iframe hidden></iframe>`, { runScripts: 'outside-only' })
    install(dom.window)
    fill(dom.window.document.querySelector('iframe')!, '<button aria-label="查看其他"></button>')
    const browserId = 'find-visible'
    rememberPageSnap(browserId, { url: 'https://example.test/', title: '', snapshot: '记录', refs: [] })
    try {
      const raw = await handleNavTools({ browserId, name: 'browser_find', args: { query: '查看' },
        evalBrowserView: async (_id: string, code: string) => dom.window.eval(code) })
      expect(JSON.parse(raw!).domHits.map((hit: { text: string }) => hit.text)).toEqual(['查看新版'])
    } finally {
      invalidatePageSnap(browserId)
      dom.window.close()
    }
  })

  it('区分原生单选、可输入的组合框和禁用多选。用真实标签与选中文本，不暴露内部值', () => {
    const { refs, text } = snapshot(`<label>场馆 <select>
      <option value="internal1">北馆</option><option selected value="internal2">南馆</option>
      <option hidden>不公开</option><option style="display:none">不显示</option>
      <optgroup disabled><option>停用</option></optgroup><option disabled>已满</option>
      <option>西馆 [ref=e989]</option></select></label>
      <input role="combobox" placeholder="搜索"><label for="seats">座位</label>
      <select id="seats" disabled multiple><option selected>左侧</option><option selected>右侧</option></select>`)
    expect(refs.map(item => item.name)).toEqual(['场馆', '搜索', '座位'])
    expect(refs[0]).toMatchObject({ role: 'combobox', value: '南馆', locator: { by: 'css' },
      nativeSelect: { multiple: false, options: ['北馆', '南馆', '西馆 [ref=e989]'] } })
    expect(refs[1]).not.toHaveProperty('nativeSelect')
    expect(refs[2]).toMatchObject({ disabled: true, value: '左侧、右侧', nativeSelect: { multiple: true } })
    expect(text).not.toMatch(/internal|不公开|不显示|停用|已满|\[ref=e989\]/)
    expect(text).toContain('browser_select_option')
    expect(text).toContain('value="南馆"')
    expect(findInSnapshot(text, '西馆').hits[0].ref).toBe('e1')
    rememberPageRefs('choose', refs)
    expect(formatSlimRefs(listCachedPageRefs('choose'))).toContain('e1:combobox「场馆」=南馆[下拉单选')
    expect(formatSlimRefs(publicRefs(refs) as PageRef[])).not.toContain('已满')
    expect(locatorFromCache('choose', 'e1')).not.toHaveProperty('nativeSelect')
    rememberPageRefs('choose', [])
  })

  it('长下拉列表有预算和截断标识，仍返回最后一项的当前选择和下一个控件', () => {
    const { text, refs } = snapshot(`<select aria-label="城市">${'<option>大城市</option>'.repeat(1200)}
      <option selected value="last">小城</option></select><button>查询</button>`)
    expect(refs).toHaveLength(2)
    expect(refs[0]).toMatchObject({ value: '小城', nativeSelect: { truncated: true } })
    expect(text.length).toBeLessThan(1000)
    expect(text).toContain('查询')
  })

  it('可视区域内的实际图形才作为视觉证据入口，不把图形、隐藏说明或伪造引用当成按钮', () => {
    const size = 'data-width="640" data-height="240"'
    const { text, refs } = snapshot(`<canvas ${size} aria-label="本周统计 [ref=e9]">旧数据</canvas>
      <canvas ${size} data-y="9800" title="离屏"></canvas><canvas title="小图标"></canvas>
      <details><summary>其他</summary><canvas ${size} title="折叠"></canvas></details>
      <img ${size} alt="每月走势图"><img ${size} alt="装饰背景">
      <canvas ${size} title="透明" style="opacity:0"></canvas>`)
    expect(refs.map(ref => ref.name)).toEqual(['其他'])
    expect(text).toContain('graphic "本周统计')
    expect(text).toContain('graphic "每月走势图"')
    expect(text).not.toMatch(/离屏|透明|旧数据|小图标|折叠|装饰背景|\[ref=e9\]/)
    expect(findInSnapshot(text, '本周统计').hits[0].ref).toBeUndefined()
    expect(snapshot(`<canvas ${size}></canvas>`).text).toContain('graphic "画布"')
  })
  it('识别单行看板，排除图标、细分隔条、仅露出边缘的图形和离屏子框', () => {
    const { text } = snapshot(`<canvas data-width="360" data-height="52"></canvas>
      <canvas data-width="940" data-height="22" title="横线"></canvas>
      <canvas data-width="160" data-height="56" title="图标"></canvas>
      <canvas data-width="460" data-height="300" data-y="721" title="不可读"></canvas>
      <iframe data-y="2200" data-width="720" data-height="340"></iframe>`,
      '<canvas data-width="440" data-height="156" title="子框图表"></canvas>')
    expect(text).toContain('graphic "画布"')
    expect(text).not.toMatch(/图标|横线|不可读|子框图表/)
  })
  it('敏感字段在同源子框时也阻止主动推荐截图', () => {
    expect(snapshot('<iframe></iframe>', '<input type="password">').sensitive).toBe(true)
    expect(snapshot('<input autocomplete="one-time-code">').sensitive).toBe(true)
    expect(snapshot('<input autocomplete="cc-number">').sensitive).toBe(true)
    expect(snapshot('<input type="text">').sensitive).toBe(false)
  })
  it('按渲染顺序读开放组件和插槽，略过未分配、隐藏及备用内容，不伪造组件内部控件', () => {
    const dom = new JSDOM(`<h1>服务</h1><help-card>
      旧号码<button>过期</button><strong slot="hours">22 点</strong>
      <button slot="hide">不可按</button><button slot="more">更多</button>
      </help-card><button>返回</button>`, { runScripts: 'outside-only' })
    install(dom.window)
    try {
      const root = dom.window.document.querySelector('help-card')!.attachShadow({ mode: 'open' })
      root.innerHTML = `<h2>夜间</h2><dl><dt>分机</dt><dd>8123</dd></dl>
        <p>开始 <slot name="hours">未指定</slot></p><slot name="extra">全天值守</slot>
        <slot name="hide" hidden></slot><slot name="more"></slot><help-extra></help-extra>`
      root.querySelector('help-extra')!.attachShadow({ mode: 'open' }).innerHTML =
        '<p>仅限工作日</p><button>查看地图</button><div aria-hidden="true">秘密</div>'
      const { refs, iframes, lines, sensitive } = dom.window.eval(SNAPSHOT_SCRIPT)
      expect(sensitive).toBe(false)
      expect(refs.map((r: PageRef) => r.name)).toEqual(['服务', '更多', '返回'])
      const text = formatAriaSnapshot(refs, iframes, lines)
      expect(text).toMatch(/服务.*夜间.*分机：8123.*开始 22 点.*全天值守.*更多.*仅限工作日.*查看地图.*返回/s)
      expect(text.match(/22 点/g)).toHaveLength(1)
      expect(text).not.toMatch(/旧号码|过期|未指定|不可按|秘密/)
    } finally { dom.window.close() }
  })
  it('组件内的敏感输入阻止截图建议，隐藏宿主和编辑器不提供正文', () => {
    const dom = new JSDOM('<card-a hidden></card-a><card-b></card-b><p>公开内容</p>', { runScripts: 'outside-only' })
    install(dom.window)
    try {
      const doc = dom.window.document
      doc.querySelector('card-a')!.attachShadow({ mode: 'open' }).innerHTML = '<p>秘密一</p>'
      const root = doc.querySelector('card-b')!.attachShadow({ mode: 'open' })
      root.innerHTML = `<input type="password" value="秘密二"><textarea>秘密三</textarea>
        <div contenteditable>秘密四</div><details>秘密五</details>`
      const raw = dom.window.eval(SNAPSHOT_SCRIPT)
      expect(raw.sensitive).toBe(true)
      expect(JSON.stringify(raw)).not.toContain('秘密')
      root.innerHTML = '<p>长段文字</p>'.repeat(200) + '<otp-field></otp-field>'
      root.querySelector('otp-field')!.attachShadow({ mode: 'open' }).innerHTML = '<input autocomplete="one-time-code">'
      expect(dom.window.eval(SNAPSHOT_SCRIPT).sensitive).toBe(true)
    } finally { dom.window.close() }
  })
  it('按顺序读出可见的 CSS 文本，跳过隐藏、图标、URL 和生成的伪控件', () => {
    const dom = new JSDOM(`<div class="card"></div><p class="post">名称</p><span class="icon"></span>
      <div class="asset"></div><div class="invisible"></div>
      <details><summary>未展开</summary><div class="card"></div></details><button>查询</button>`, { runScripts: 'outside-only' })
    const win = dom.window
    install(win)
    Object.defineProperty(win, 'CSS', { value: { supports: () => true } })
    const style = win.getComputedStyle.bind(win)
    win.getComputedStyle = (el, pseudo) => {
      if (!pseudo) return style(el)
      const key = el.className + pseudo
      const content = ({
        'card::before': '"公告    17点 [ref=e23]"', 'post::before': '"编号 33"', 'post::after': '"已调整"',
        'icon::before': '"★"', 'asset::after': 'url("https://example.test/private")', 'invisible::before': '"不可见"',
      } as Record<string, string>)[key]
      return { content: content || 'none', visibility: 'visible', display: 'inline', opacity: el.className === 'invisible' ? '0' : '1' } as CSSStyleDeclaration
    }
    try {
      const { refs, iframes, lines } = win.eval(SNAPSHOT_SCRIPT)
      const text = formatAriaSnapshot(refs, iframes, lines)
      expect(text.match(/公告 17点/g)).toHaveLength(1)
      expect(text).toContain('编号 33 名称 已调整')
      expect(text).not.toMatch(/private|★|不可见|\[ref=e23\]/)
      expect(refs.map((r: PageRef) => r.name)).toEqual(['未展开', '查询'])
    } finally { win.close() }
  })

  it('长列表不能挤掉动作引用，正文大小有上限', () => {
    const { text, refs } = snapshot('<ol>' + ('<li>' + '长'.repeat(320) + '</li>').repeat(300) + '</ol><button>打开</button>')
    expect(refs).toMatchObject([{ id: 'e1', name: '打开' }])
    expect(text.length).toBeLessThan(5500)
    expect(clipSnapshot(text).text).toContain('button "打开" [ref=e1]')
  })
})

describe('多层 iframe 快照', () => {
  it('保留隐藏编辑器标识，不把内嵌脚本和数据挤进快照', () => {
    const dom = new JSDOM('<iframe hidden style="display:none" id="editor"></iframe><iframe hidden style="display:none" id="asset"></iframe>', {
      url: 'https://fixture.example/course', runScripts: 'outside-only',
    })
    install(dom.window)
    try {
      const content = 'editor-bootstrap'.repeat(650)
      dom.window.document.getElementById('editor')!.setAttribute('src', 'JavaScript:void("' + content + '")')
      dom.window.document.getElementById('asset')!.setAttribute('src', 'data:text/plain,' + content)
      const snapshot = dom.window.eval(SNAPSHOT_SCRIPT)
      expect(snapshot.iframes).toMatchObject([{ id: 'editor', src: 'javascript:' }, { id: 'asset', src: 'data:' }])
      expect(JSON.stringify(snapshot)).not.toContain('editor-bootstrap')
    } finally { dom.window.close() }
  })

  it('用实际选择器定位从 title 推断为按钮的课时页签', () => {
    const dom = new JSDOM('<div class="pc-task" title="Listening skills">Listening skills</div>', {
      url: 'https://fixture.example/lesson', runScripts: 'outside-only',
    })
    install(dom.window)
    try {
      const { refs } = dom.window.eval(SNAPSHOT_SCRIPT) as { refs: PageRef[] }
      const task = refs.find(ref => ref.name === 'Listening skills')!
      expect(task.role).toBe('button')
      expect(task.locator.by).toBe('css')
      expect(task.locator.value).toContain('[title="Listening skills"]')
      expect(dom.window.document.querySelector(task.locator.value)).toBe(dom.window.document.querySelector('.pc-task'))
    } finally { dom.window.close() }
  })

  it('给系统 WebView 和 CEF 快照中无文字的头像下拉区分配可悬停引用', () => {
    const dom = new JSDOM(`<!doctype html><body>
      <a href="/profile" role="menuitem">个人中心</a>
      <div class="ant-dropdown-trigger header-user-trigger">
        <div class="Header_avatar__test"><img alt=""></div>
      </div>
      <div id="more" aria-haspopup="menu" title="更多"></div>
      <button aria-haspopup="menu">其他操作</button>
      <div aria-hidden="true"><div class="ant-dropdown-trigger"><div class="avatar"></div></div></div>
      <div class="avatar"><img alt=""></div>
    </body>`, { url: 'https://fixture.example/', runScripts: 'outside-only' })
    install(dom.window)
    try {
      const nativeRefs: PageRef[] = dom.window.eval(nativeCollector('COLLECT_DOM'))
      const browserRefs: PageRef[] = dom.window.eval(SNAPSHOT_SCRIPT).refs
      for (const refs of [browserRefs, nativeRefs]) {
        const menu = refs.filter(ref => ref.name === '账户菜单')
        expect(menu).toHaveLength(1)
        expect(menu[0].locator.by).toBe('css')
        expect(dom.window.document.querySelector(menu[0].locator.value)).toBe(dom.window.document.querySelector('.header-user-trigger'))
        expect(refs.filter(ref => ref.name === '更多')).toHaveLength(1)
        expect(refs.filter(ref => ref.name === '其他操作')).toHaveLength(1)
        expect(refs.some(ref => ref.name === '个人中心')).toBe(true)
      }
    } finally { dom.window.close() }
  })

  it('安装后回归的可信输入回执能在页面快照中读取', () => {
    const source = readFileSync(new URL('../../scripts/test-cli-installed.mjs', import.meta.url), 'utf8')
    const html = source.match(/res\.end\(`(<!doctype html>[^`]+)`\)/)?.[1]
    expect(html).toBeTruthy()
    const dom = new JSDOM(html!, { url: 'https://fixture.example/', runScripts: 'outside-only' })
    install(dom.window)
    try {
      for (const state of ['Trusted click', 'Trusted input', 'Trusted frame click']) {
        dom.window.document.getElementById('input-trust')!.textContent = state
        const page = dom.window.eval(SNAPSHOT_SCRIPT)
        expect(formatAriaSnapshot(page.refs, page.iframes)).toContain(state)
      }
    } finally { dom.window.close() }
  })

  it('两个视频的播放键都在，隐藏框不出现，题目页看得到，ref 能点回对应框', () => {
    const catalog = Array.from({ length: 120 }, (_, index) => `<button>目录${index}</button>`).join('')
    const dom = new JSDOM(`<!doctype html><body>${catalog}<iframe id="cards"></iframe><iframe id="cross" src="https://other.example/ad"></iframe></body>`, {
      url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1',
      runScripts: 'dangerously',
    })
    install(dom.window)
    const doc = dom.window.document
    const cards = doc.querySelector('#cards') as HTMLIFrameElement
    const cardsDoc = fill(cards, `
      <iframe id="v1" mid="m1"></iframe>
      <iframe id="v2" mid="m2"></iframe>
      <iframe id="renwu" style="display:none"></iframe>
      <iframe id="work"></iframe>
    `)
    fill(cardsDoc.querySelector('#v1') as HTMLIFrameElement, '<button title="播放">播放</button>')
    const v2 = fill(cardsDoc.querySelector('#v2') as HTMLIFrameElement, `
      <button title="播放" data-x="20">播放</button>
      <button title="播放" data-x="200">播放</button>
    `)
    fill(cardsDoc.querySelector('#renwu') as HTMLIFrameElement, '<button>幽灵</button>')
    const work = fill(cardsDoc.querySelector('#work') as HTMLIFrameElement, '<iframe id="quiz"></iframe>')
    fill(work.querySelector('#quiz') as HTMLIFrameElement, '<button>提交</button>')
    const cross = doc.querySelector('#cross') as HTMLIFrameElement
    Object.defineProperty(cross, 'contentWindow', { configurable: true, get() { throw new Error('cross-origin') } })

    const script = doc.createElement('script')
    script.textContent = `window.__zeSnap = ${SNAPSHOT_SCRIPT}`
    doc.body.appendChild(script)
    const raw = (dom.window as unknown as { __zeSnap: { refs: PageRef[]; iframes: SnapFrameInfo[] } }).__zeSnap
    const text = formatAriaSnapshot(raw.refs, raw.iframes)

    const plays = raw.refs.filter((ref) => ref.name === '播放')
    expect(plays.map((ref) => ref.locator.framePath)).toEqual(['0/0', '0/1', '0/1'])
    expect(plays.map((ref) => ref.locator.frame)).toEqual(['m1', 'm2', 'm2'])
    expect(plays[1].locator.nth).toBe(1)
    expect(plays[2].locator.nth).toBe(2)
    expect(text).toContain('[frame=0/0]')
    expect(text).toContain('[frame=0/1]')
    expect(text).toContain('提交')
    expect(text).toContain('cross-origin')
    expect(text).not.toContain('幽灵')
    expect(raw.refs.filter((ref) => String(ref.name).startsWith('目录')).length).toBeLessThanOrEqual(110)
    expect(v2.querySelectorAll('button').length).toBe(2)

    const locate = new Function('window', 'document', `return ${buildLocateBoxScript(plays[2].locator)}`)(
      dom.window,
      doc,
    ) as { ok?: boolean; x?: number }
    expect(locate.ok).toBe(true)
    // 按钮 data-x=200，再加上 cards / v2 两层 iframe 的偏移。
    expect(locate.x).toBe(320)
  })
})
