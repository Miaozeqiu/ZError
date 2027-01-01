import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { SNAPSHOT_SCRIPT } from '../../src/services/browser/engine/snapshot'
import { publicRefs, type PageRef } from '../../src/services/browser/engine/refs'

function page(html: string) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://school.test/' })
  const win = dom.window
  const doc = win.document
  Object.defineProperty(win, 'CSS', { value: { supports: () => false } })
  win.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 128, height: 80, right: 128, bottom: 80 } as DOMRect)
  Object.defineProperty(win.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) {
    return this.textContent
  } })
  const refs = () => win.eval(SNAPSHOT_SCRIPT).refs as PageRef[]
  return { doc, refs, close: () => dom.window.close() }
}

describe('非标准搜索和结果入口', () => {
  const search = '<div><span><input type="text" aria-label="搜索输入框" placeholder="每日热搜"></span>' +
    '<div id="mask"><span>推荐词</span></div></div>'
  it('搜索用途按原生类型和无障碍语义提供，不把描述查找问题的输入框当搜索框', () => {
    const { refs, close } = page('<input type="search" aria-label="Bücher"><input role="searchbox" aria-label="本地"><input aria-label="查找不到密码怎么办">')
    try {
      expect(refs().map(ref => ref.role)).toEqual(['searchbox', 'searchbox', 'textbox'])
    } finally { close() }
  })

  it('只提供实际覆盖层，激活后采用不随滚动提示变化的定位', () => {
    const { doc, refs, close } = page(search)
    try {
      const cover = doc.getElementById('mask')!
      const input = doc.querySelector('input')!
      const icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
      icon.getBoundingClientRect = () => ({ width: 14, height: 14 } as DOMRect)
      cover.append(icon)
      doc.elementFromPoint = () => cover.children[0]
      doc.elementsFromPoint = () => [cover.children[0], cover, input]
      const first = refs()
      expect(first).toHaveLength(1)
      expect(first[0]).toMatchObject({ name: '激活搜索输入框', role: 'button', locator: { by: 'css', value: '#mask' } })
      cover.remove()
      doc.elementsFromPoint = () => [input]
      const next = refs()[0]
      input.placeholder = '另一个推荐词'
      expect(next).toMatchObject({ role: 'textbox', name: '搜索输入框' })
      expect(doc.querySelector(next.locator.value)).toBe(input)
    } finally { close() }
  })

  it.each(['<button>确认</button>', '<div role="dialog">确认</div>', '购买', '<input>'])('不代点其他遮挡 %s', obstacle => {
    const { doc, refs, close } = page(search.replace('<span>推荐词</span>', obstacle))
    try {
      const cover = doc.getElementById('mask')!
      doc.elementFromPoint = () => cover
      doc.elementsFromPoint = () => [cover, doc.querySelector('input')!]
      expect(refs().some(ref => ref.name.startsWith('激活'))).toBe(false)
    } finally { close() }
  })

  const card = (id: string, school: string) => '<div style="cursor:pointer"><div><img src="/cover-' + id + '.png"></div>' +
    '<div><span>数据</span><span>结构</span>' + '\n<a>' + school + '</a>\n教师甲</div></div>'
  it('高亮拆词与同名卡片仍能区分，图片路径失效时不点击新位置', () => {
    const { doc, refs, close } = page(card('a', '学校甲') + card('b', '学校乙'))
    try {
      const [a, b] = Array.from(doc.body.children) as HTMLElement[]
      a.onclick = b.onclick = () => {}
      const items = refs().filter(ref => ref.role === 'button')
      expect(items.map(item => item.name)).toEqual(['数据结构 · 学校甲 · 教师甲', '数据结构 · 学校乙 · 教师甲'])
      expect(JSON.stringify(publicRefs(items))).not.toMatch(/cover-|locator|_blank/)
      expect(doc.querySelector(items[0].locator.value)).toBe(a.querySelector('img'))
      doc.body.prepend(b)
      // jsdom caches :nth-of-type for moved nodes. A fresh parse checks
      // the positional selector against the actual reordered document.
      const sorted = new JSDOM(doc.body.innerHTML)
      try {
        expect(sorted.window.document.querySelector(items[0].locator.value)).toBeNull()
      } finally { sorted.window.close() }
    } finally { close() }
  })

  it('普通配图、表单、播放或报名入口不推断为结果卡片', () => {
    const { doc, refs, close } = page(card('a', '甲') + card('b', '乙') + card('c', '报名') + card('d', '播放'))
    try {
      const [a, b, c, d] = Array.from(doc.body.children) as HTMLElement[]
      b.appendChild(doc.createElement('input'))
      b.onclick = c.onclick = d.onclick = () => {}
      expect(a.onclick).toBeNull()
      expect(refs().some(ref => ref.role === 'button')).toBe(false)
    } finally { close() }
  })
})
