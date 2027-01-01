// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
const documentScript = readFileSync('src-tauri/src/app_browser/document_script.js', 'utf8')
const credentialField = readFileSync('src-tauri/src/browser_credential_field.js', 'utf8')
const script = `((credentialField) => ${documentScript})(${credentialField})`
const run = (args: object, expected: object = { url: location.href }) => window.eval(`(${script})(${JSON.stringify(expected)},${JSON.stringify(args)})`)
beforeEach(() => {
  document.body.innerHTML = '<input id="account" value="private-account"><input id="password" type="password" value="private-password"><input id="captcha"><video id="video"></video><button id="next">Next</button>'
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{ width: 100, height: 40 }] as any)
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
describe('原生固定文档脚本', () => {
  function editor() {
    document.body.innerHTML = '<iframe id="first"></iframe><iframe id="second"></iframe>'
    const frame = document.querySelector<HTMLIFrameElement>('#second')!
    const body = frame.contentDocument!.body
    body.innerHTML = '<p><br></p>'
    body.setAttribute('contenteditable', 'true')
    Object.defineProperty(body, 'isContentEditable', { get: () => body.getAttribute('contenteditable') === 'true' })
    vi.spyOn(frame.contentDocument!.defaultView!.HTMLElement.prototype, 'getClientRects').mockReturnValue([{ width: 80, height: 20 }] as any)
    return { frame, body }
  }
  it('只读编辑框状态不输出已有正文、图片或子文档，也不扩大普通读写权限', () => {
    const { body } = editor()
    const query = () => run({ action: 'query', selector: 'iframe', limit: 2, allowFlags: true }).nodes
    expect(query().map((n: { editorEmpty?: boolean }) => n.editorEmpty)).toEqual([undefined, true])
    for (const html of ['<p>private-draft</p><p>second paragraph</p>', '<p><img alt="private-draft"></p>']) {
      body.innerHTML = html
      const nodes = query()
      expect(nodes[1].editorEmpty).toBe(false)
      expect(JSON.stringify(nodes)).not.toContain('private-draft')
      expect(run({ action: 'value', selector: '#second' }).ok).toBe(false)
      expect(run({ action: 'fill', selector: '#second', text: '8', allowFlags: true }).ok).toBe(false)
      expect(body.innerHTML).toBe(html)
    }
  })
  it('未授权、私密、只读、不明确的编辑器没有空白标记', () => {
    const { frame, body } = editor()
    const check = (allowFlags = true) => run({ action: 'query', selector: '#second', limit: 1, allowFlags }).nodes[0].editorEmpty
    expect(check(false)).toBeUndefined()
    for (const html of ['<p hidden>secret</p>', '<input type="password">', '<span data-zerror-private>secret</span>',
      '<p><br></p><p><br></p>', '<div contenteditable="false">secret</div>']) {
      body.innerHTML = html
      expect(check()).toBeUndefined()
    }
    body.innerHTML = '<p><br></p>'
    body.setAttribute('contenteditable', 'false')
    expect(check()).toBeUndefined()
    body.setAttribute('contenteditable', 'true')
    frame.setAttribute('sandbox', '')
    expect(check()).toBeUndefined()
    frame.removeAttribute('sandbox')
    document.body.insertAdjacentHTML('beforeend','<input type="password">')
    expect(check()).toBeUndefined()
  })
  it('uses the exact visible owner of an inherited blank editor as one text field, never a sibling frame', () => {
    const { body } = editor()
    const args = { selector: '#second', text: '8', allowFlags: true }
    const input = vi.fn()
    body.addEventListener('input', input)
    expect(run({ ...args, action: 'value' })).toMatchObject({ ok: true, value: '' })
    expect(run({ ...args, action: 'fill' })).toMatchObject({ ok: true, filled: true })
    expect(input).toHaveBeenCalledOnce()
    expect(body.querySelector('p')?.textContent).toBe('8')
    expect(run({ ...args, action: 'value' })).toMatchObject({ ok: true, value: '8' })
    expect(run({ ...args, action: 'compare' })).toMatchObject({ ok: true, matches: true })
    expect(run({ ...args, action: 'fill', text: '9' })).toMatchObject({ ok: false, dispatched: false })
    expect(body.textContent).toBe('8')
    expect(document.querySelector<HTMLIFrameElement>('#first')!.contentDocument!.body.textContent).toBe('')
    expect(input).toHaveBeenCalledOnce()
  })
  it('refuses nested private, noneditable, non-blank or complex documents as fields', () => {
    const { body, frame } = editor()
    const blocked = () => {
      for (const action of ['value', 'compare', 'fill']) {
        expect(run({ action, selector: '#second', text: '9', allowFlags: true })).toMatchObject({ ok: false })
      }
    }
    for (const html of ['<p>A</p><p>B</p>', '<p><img></p>', '<input type="password">', '<span data-zerror-private>hidden</span>',
      '<p hidden>hidden</p>', '<p aria-hidden="true">hidden</p>', '<div aria-readonly="true"><br></div>']) {
      body.innerHTML = html
      const before = body.innerHTML
      blocked()
      expect(body.innerHTML).toBe(before)
    }
    body.innerHTML = '<p><br></p>'
    body.setAttribute('contenteditable', 'false')
    blocked()
    body.setAttribute('contenteditable', 'true')
    document.body.setAttribute('data-zerror-private', '')
    try { blocked() } finally { document.body.removeAttribute('data-zerror-private') }
    frame.contentDocument!.head.innerHTML = '<meta data-zerror-private>'
    blocked()
    frame.contentDocument!.head.innerHTML = ''
    const privateInput = document.createElement('input')
    privateInput.type = 'password'
    document.body.append(privateInput)
    blocked()
    privateInput.remove()
    expect(run({ action: 'fill', selector: '#second', text: '9', allowFlags: false })).toMatchObject({ ok: false })
    Object.defineProperty(frame.contentDocument!, 'URL', { value: 'https://other.example/' })
    blocked()
  })
  it('stops if a blank editor rejects input or changes during focus', () => {
    const { body, frame } = editor()
    const fill = () => run({ action: 'fill', selector: '#second', text: '8', allowFlags: true })
    body.addEventListener('beforeinput', e => e.preventDefault(), { once: true })
    expect(fill()).toMatchObject({ ok: false, dispatched: false })
    expect(body.textContent).toBe('')
    vi.spyOn(body, 'focus').mockImplementation(() => frame.remove())
    expect(fill()).toMatchObject({ ok: false, dispatched: false })
    expect(body.textContent).toBe('')
  })
  it('Windows 只为当前可见 HTTPS PDF 追加页码，保留签名查询和原节点，不重复加载同页', () => {
    document.body.innerHTML = '<embed type="application/pdf" src="https://cdn.example/a.pdf?file=1%2F2"><div></div>'
    const pdf = document.querySelector('embed')!
    const sibling = pdf.nextSibling
    vi.spyOn(pdf, 'getBoundingClientRect').mockReturnValue({left:1,top:2,right:201,bottom:302} as DOMRect)
    const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
    const hit = vi.fn().mockReturnValue(pdf)
    Object.defineProperty(document,'elementFromPoint',{value:hit, configurable:true})
    try {
      const args = {action:'scroll', selector:'embed', amount:320, pdfPaging:true, pdfPage:2}
      const hint = () => run({action:'query',selector:'embed',limit:1,pdfPaging:true}).nodes[0].scroll.pdfPageHint
      expect(hint()).toBe(1)
      expect(run(args)).toEqual({ok:true,dispatched:true,pdfPage:2})
      expect(pdf.src).toBe('https://cdn.example/a.pdf?file=1%2F2#page=2')
      expect(pdf.nextSibling).toBe(sibling)
      expect(hint()).toBe(2)
      expect(run(args).dispatched).toBe(false)
      expect(run({...args,pdfPage:0}).ok).toBe(false)
      expect(run({...args,pdfPaging:false,pdfPage:3}).ok).toBe(false)
      hit.mockReturnValue(sibling)
      expect(run({...args,pdfPage:3}).reason).toBe('covered')
      hit.mockReturnValue(pdf)
      for (const src of ['https://cdn.example/a.pdf#zoom=90','https://cdn.example/a.html','http://cdn.example/a.pdf','data:application/pdf,']) {
        pdf.src = src
        expect(hint()).toBeUndefined()
        expect(run(args).dispatched).toBe(false)
        expect(pdf.src).toBe(src)
      }
    } finally {
      if (original) Object.defineProperty(document,'elementFromPoint',original)
      else Reflect.deleteProperty(document,'elementFromPoint')
    }
  })
  it('内嵌 PDF 只在可见区域内定位滚轮，遮挡时不发送输入', () => {
    document.body.innerHTML = '<embed type="application/pdf"><div></div>'
    const pdf = document.querySelector('embed')!
    vi.spyOn(pdf, 'getBoundingClientRect').mockReturnValue({left:10,top:-80,right:210,bottom:240} as DOMRect)
    const hit = vi.fn().mockReturnValue(pdf)
    const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
    Object.defineProperty(document,'elementFromPoint',{value:hit, configurable:true})
    try {
      const args = {action:'scroll', selector:'embed', amount:320}
      expect(run(args)).toMatchObject({ok:true,dispatched:false,pdfWheel:{x:110,y:120}})
      hit.mockReturnValue(document.querySelector('div'))
      expect(run(args)).toMatchObject({ok:false,reason:'covered',dispatched:false})
    } finally {
      if (original) Object.defineProperty(document,'elementFromPoint',original)
      else Reflect.deleteProperty(document,'elementFromPoint')
    }
  })
  it('显式读回答案字段，但登录页和私密节点仍不可读取', () => {
    expect(run({ action: 'value', selector: '#account' })).toMatchObject({ ok: false, reason: 'private_input' })
    document.body.innerHTML = '<textarea id="answer">已有答案</textarea><input id="hidden" type="hidden" value="private">'
    expect(run({ action: 'value', selector: '#answer' })).toMatchObject({ ok: true, value: '已有答案' })
    expect(run({ action: 'value', selector: '#hidden' })).toMatchObject({ ok: false })
    document.querySelector('#answer')!.setAttribute('data-zerror-private', 'true')
    expect(run({ action: 'value', selector: '#answer' })).toMatchObject({ ok: false })
  })
  it.each(['username', 'current-password', 'new-password', 'one-time-code', 'cc-number'])(
    '适配包读取、比较和写入均尊重 %s 的原生用途', purpose => {
      document.body.innerHTML = `<input id="target" autocomplete="section-a ${purpose}" value="private-example">`
      const args = { selector: '#target', text: 'private-example' }
      for (const action of ['value', 'compare']) {
        expect(run({ ...args, action })).toMatchObject({ ok: false, reason: 'private_input' })
      }
      const result = run({ ...args, action: 'fill', text: 'new-value' })
      if (purpose === 'one-time-code') expect(result).toMatchObject({ ok: true, filled: true })
      else {
        expect(result).toMatchObject({ ok: false, dispatched: false, reason: 'private_input' })
        expect(document.querySelector<HTMLInputElement>('#target')!.value).toBe('private-example')
      }
    },
  )

  it('读取不会返回输入框的值，普通填写不能操作密码或受保护账号', () => {
    const read = run({ action: 'query', selector: 'input', limit: 40 })
    expect(JSON.stringify(read)).not.toContain('private-account')
    expect(JSON.stringify(read)).not.toContain('private-password')
    expect(run({ action: 'fill', selector: '#password', text: 'other' })).toMatchObject({ ok: false, reason: 'private_input' })
    document.querySelector('#account')!.setAttribute('data-zerror-private', 'true')
    expect(run({ action: 'fill', selector: '#account', text: 'other' })).toMatchObject({ ok: false })
    expect(run({ action: 'fill', selector: '#captcha', text: 'abcde' })).toMatchObject({ ok: true, filled: true })
    expect(() => run({ action: 'click', selector: '#next' }, { url: 'https://other.example/' })).toThrow('Document changed')
  })
  it('媒体结束后释放监听和计时器，取消与超时也释放资源', async () => {
    vi.useFakeTimers()
    const media = document.querySelector('video')!
    let ended = false
    Object.defineProperty(media, 'ended', { get: () => ended })
    const args = { action: 'media_wait', selector: 'video', until: 'ended', timeoutMs: 30000, wait_id: 'one' }
    const pending = run(args)
    // WebKit may dispatch pause before ended, with ended already true.
    ended = true; media.dispatchEvent(new Event('pause'))
    expect(await pending).toMatchObject({ event: 'ended', ended: true })
    expect(vi.getTimerCount()).toBe(0)
    ended = false
    const cancelled = run({ ...args, wait_id: 'two' })
    run({ action: 'media_cancel', wait_id: 'two' })
    expect(await cancelled).toMatchObject({ event: 'cancelled' })
    expect(vi.getTimerCount()).toBe(0)
    const timed = run({ ...args, wait_id: 'three', timeoutMs: 50 })
    await vi.advanceTimersByTimeAsync(50)
    expect(await timed).toMatchObject({ event: 'timeout' })
    expect(vi.getTimerCount()).toBe(0)
  })
  it('同网址重载也不能复用 fallback 文档身份', () => {
    const identity = run({ action: 'identity' })
    expect(identity.frameId).toBe('wry-main')
    expect(run({ action: 'query', selector: '#next', limit: 1 }, identity)).toMatchObject({ ok: true })
    expect(() => run({ action: 'click', selector: '#next' }, { ...identity, loaderId: 'replaced' })).toThrow('Document changed')
  })
})

it('按有界分页返回可定位节点，普通填答只可检查是否为空和相等', () => {
  document.body.innerHTML = '<section><input id="first" value="example-one"><textarea id="second">example-two</textarea></section>'
  const read = run({ action: 'query', selector: 'input,textarea', offset: 1, limit: 1 })
  expect(read.total).toBe(2)
  expect(read.nodes).toHaveLength(1)
  expect(read.nodes[0]).toMatchObject({ index: 2, hasValue: true, text: '' })
  expect(document.querySelector(read.nodes[0].selector)?.id).toBe('second')
  expect(JSON.stringify(read)).not.toContain('example-two')
  expect(run({ action: 'compare', selector: '#second', text: 'example-two' })).toEqual({ ok: true, matches: true })
  expect(run({ action: 'compare', selector: '#second', text: 'different' })).toEqual({ ok: true, matches: false })
  document.querySelector('#first')!.setAttribute('data-zerror-private', 'true')
  expect(run({ action: 'compare', selector: '#first', text: 'example-one' })).toMatchObject({ ok: false, reason: 'private_input' })
})

it('只允许导出有界图片元素，不截取普通容器或密码控件', async () => {
  const { webcrypto } = await import('node:crypto')
  Object.defineProperty(window.crypto, 'subtle', { configurable: true, value: webcrypto.subtle })
  Object.defineProperty(window, 'TextEncoder', { configurable: true, value: TextEncoder })
  document.body.innerHTML = '<img id="image" width="120" height="40"><div id="container"></div>'
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as any)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,' + 'A'.repeat(44))
  expect(await run({ action: 'image', selector: '#image' })).toMatchObject({ ok: true, image_id: expect.stringMatching(/^[a-f0-9]{64}$/), width: 120, height: 40 })
  expect(run({ action: 'image', selector: '#container' })).toMatchObject({ ok: false, reason: 'not_image' })
  document.querySelector('img')!.width = 5000
  expect(run({ action: 'image', selector: '#image' })).toMatchObject({ ok: false, reason: 'image_size' })
})

it('课程音频绑定同一文档中的音频元素，并排除临时媒体与登录页', () => {
  document.body.innerHTML = '<audio title="http://cdn.example.test/source.mp3#duration=3"></audio><video src="https://cdn.example.test/video.mp3"></video>'
  const args = { action: 'media_sources', host:'example.test', selector: 'audio,video', sources: ['https://cdn.example.test/source.mp3'] }
  expect(run(args)).toEqual({ ok: true })
  expect(run({ ...args, sources: ['https://cdn.example.test/video.mp3'] })).toMatchObject({ ok: false, reason: 'media_changed' })
  document.querySelector('audio')!.setAttribute('title', 'blob:https://cdn.example.test/example')
  expect(run(args)).toMatchObject({ ok: false, reason: 'media_changed' })
  document.body.insertAdjacentHTML('beforeend', '<input type="password">')
  expect(run(args)).toMatchObject({ ok: false, reason: 'private_page' })
})

it('跨域听力材料只接受播放器实际加载的音源', () => {
  const policy = JSON.parse(readFileSync('src-tauri/security/embedded-audio.json', 'utf8'))
  expect(policy).toContainEqual({player:'https://mooc1.chaoxing.com/ananas/common-modules/audioplay/audioplay.html',sourceOrigin:'https://s2.cldisk.com'})
  const source = 'https://cdn.sample-education.test/audio/example.mp3'
  document.body.innerHTML = `<audio title="${source}"><source src="${source}"></audio>`
  const args = { action: 'media_sources', host:'education.test', selector: 'audio', sources: [source] }
  expect(run(args)).toMatchObject({ ok: false, reason: 'media_changed' })
  const audio = document.querySelector('audio')!
  Object.defineProperty(audio, 'currentSrc', { configurable: true, value: source })
  expect(run(args)).toEqual({ ok: true })
  Object.defineProperty(audio, 'currentSrc', { configurable:true, value: source.replace('https:', 'http:') })
  expect(run(args)).toMatchObject({ ok: false, reason: 'media_changed' })
  Object.defineProperty(audio, 'currentSrc', { value: 'https://cdn.sample-education.test/audio/other.mp3' })
  expect(run(args)).toMatchObject({ ok: false, reason: 'media_changed' })
})

it('额外 DOM 属性只有通过原生凭据隔离后才投影，私密属性和值始终排除', () => {
  document.body.innerHTML = '<div id="row" data-course="42" onclick="openCourse(42)" value="private" style="color:red">课程</div>'
  const args = { action: 'query', selector: '#row', limit: 1, attributes: ['data-course','onclick','value','style'] }
  expect(run(args).nodes[0].attributes['data-course']).toBeUndefined()
  const row = run({ ...args, allowFlags: true }).nodes[0]
  expect(row.attributes['data-course']).toBe('42')
  expect(row.attributes.onclick).toBe('openCourse(42)')
  expect(row.attributes.value).toBeUndefined()
  expect(row.attributes.style).toBeUndefined()
  document.querySelector('#row')!.setAttribute('data-zerror-private','true')
  const hidden = run({ ...args, allowFlags: true }).nodes[0]
  expect(hidden.text).toBe('')
  expect(hidden.attributes['data-course']).toBeUndefined()
})

it('只对允许读取的隐藏数字提供零值标记，不暴露原值', () => {
  document.body.innerHTML = '<input type="hidden" value="0"><input type="hidden" value="12">' +
    '<input type="hidden" value=""><input type="hidden" value="text"><input value="0">' +
    '<div data-zerror-private><input type="hidden" value="0"></div><input type="password" value="0">'
  const args = { action: 'query', selector: 'input', limit: 10, attributes: ['value'] }
  for (const node of run(args).nodes) expect(node.valueIsZero).toBeUndefined()
  const { nodes } = run({ ...args, allowFlags: true })
  expect(nodes.map((node: { valueIsZero?: boolean }) => node.valueIsZero))
    .toEqual([true, false, undefined, undefined, undefined, undefined, undefined])
  for (const node of nodes) expect(node.attributes.value).toBeUndefined()
})

it('字形读取拒绝登录文档和无效光栅，只输出所选字体的有界位图特征', async () => {
  const raster = { size:48, fontSize:36, baseline:38, threshold:30, coarse:16, fine:24 }
  document.body.insertAdjacentHTML('beforeend','<div id="glyph" style="font-family:fixture-font">甲</div>')
  const args = { action:'glyphs', selector:'#glyph', characters:'甲', raster }
  expect(await run(args)).toMatchObject({ok:false,reason:'private_input'})
  document.querySelector('#password')!.remove()
  expect(await run({...args,characters:'甲'.repeat(17)})).toMatchObject({ok:false,reason:'invalid_raster'})
  Object.defineProperty(document,'fonts',{configurable:true,value:{load:async()=>[{status:'loaded'}]}})
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockImplementation(function(this:HTMLCanvasElement) {
    const canvas=this
    return { clearRect:()=>{}, fillText:()=>{}, measureText:()=>({width:10}), getImageData:()=>({data:new Uint8ClampedArray(canvas.width*canvas.height*4).fill(255)}) } as any
  })
  const response = await run(args)
  expect(response).toMatchObject({ok:true,family:'fixture-font',webFont:true,glyphs:[{character:'甲',covered:true,empty:false}]})
  expect(response.glyphs[0].coarse).toHaveLength(32)
  expect(response.glyphs[0].fine).toHaveLength(72)
  expect(new Set(response.glyphs[0].coarse)).toEqual(new Set([255]))
  Object.defineProperty(document,'fonts',{configurable:true,value:{load:async()=>[]}})
  expect(await run(args)).toMatchObject({ok:true,webFont:false})
})

it('reports page initialization until DOMContentLoaded, without waiting for media', () => {
  const args = { action:'query', selector:'#next', limit:1 }
  const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading')
  expect(run(args).loading).toBe(true)
  state.mockReturnValue('interactive')
  const navigation = { domContentLoadedEventEnd: 0 }
  vi.spyOn(window, 'performance', 'get').mockReturnValue({ getEntriesByType: () => [navigation] } as unknown as Performance)
  expect(run(args).loading).toBe(true)
  navigation.domContentLoadedEventEnd = 128
  expect(run(args).loading).toBeUndefined()
  state.mockReturnValue('complete')
  expect(run(args).loading).toBeUndefined()
})
