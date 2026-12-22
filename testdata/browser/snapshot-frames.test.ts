import { JSDOM, type DOMWindow } from 'jsdom'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildLocateBoxScript } from '../../src/services/browser/engine/locate'
import { formatAriaSnapshot, SNAPSHOT_SCRIPT, type SnapFrameInfo } from '../../src/services/browser/engine/snapshot'
import type { PageRef } from '../../src/services/browser/engine/refs'
import { nativeCollector } from './nativeCollector'

const install = (win: DOMWindow) => {
  win.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const st = win.getComputedStyle(this)
    if (st.display === 'none' || st.visibility === 'hidden' || this.getAttribute('data-hidden') === '1') {
      return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() { return {} } }
    }
    const left = Number(this.getAttribute('data-x') || 30)
    const top = Number(this.getAttribute('data-y') || 40)
    return { left, top, width: 120, height: 40, right: left + 120, bottom: top + 40, x: left, y: top, toJSON() { return {} } }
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
