// Run with node --test src-tauri/src/webview2_input/child.test.cjs
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { runInNewContext } = require('node:vm')
const script = (name, globals) => runInNewContext(readFileSync(join(__dirname, name + '.js'), 'utf8'), globals)

test('UEditor caret sentinels do not turn successful typing into a failed locator', () => {
  const verify = script('verify_fill', {})
  const body = { isConnected: true, isContentEditable: true, tagName: 'BODY', classList: {contains: c => c === 'view'}, textContent: '题干\u200b' }
  assert.equal(verify.call(body, '题干'), true)
  assert.equal(verify.call({ ...body, tagName: 'DIV' }, '题干'), false)
  assert.equal(verify.call({ ...body, textContent: '题\u200b干' }, '题干'), false)
  assert.equal(verify.call({ ...body, textContent: '题干 ' }, '题干'), false)
  assert.equal(verify.call({ ...body, isContentEditable: false, value: '题干\u200b' }, '题干'), false)
  assert.equal(verify.call({ ...body, isConnected: false }, '题干'), false)
})

function fixture() {
  function page(url, name, parent) {
    const children = [], controls = new Map()
    const win = { parent, name, getComputedStyle: () => ({ visibility: 'visible' }) }
    const doc = win.document = {
      defaultView: win, children, controls, location: { href: url },
      querySelectorAll: css => css === 'iframe,frame' ? children : (controls.get(css) || []),
    }
    return doc
  }
  const root = page('http://localhost:1420/', '', null)
  const add = (parent, id, url, cross = false) => {
    const frame = { id, name: id, ownerDocument: parent, isConnected: true, src: url,
      matches: selector => selector === 'iframe,frame', getAttribute: () => null }
    parent.children.push(frame)
    frame.contentDocument = cross ? null : page(url, id, parent.defaultView)
    if (!cross) frame.contentDocument.defaultView.frameElement = frame
    return frame
  }
  const field = doc => {
    const control = { ownerDocument: doc, isConnected: true, matches: () => false, getClientRects: () => [{ width: 20, height: 20 }] }
    doc.controls.set('#workTitle', [control])
    return control
  }
  const globals = { document: root, window: root.defaultView, top: root.defaultView }
  const lookup = script('child_lookup', globals)
  const local = script('child_local', globals)
  const locate = script('../webview2_input', globals)
  const resolve = (owner, hint) => local.call(owner, { by: 'css', value: '#workTitle', frame: hint }, locate)
  return { root, add, field, lookup, resolve }
}

test('nested about:blank editors are selected by owner name, not by the top URL or another field', () => {
  const { root, add, field, lookup, resolve } = fixture()
  const course = add(root, 'course', 'http://localhost:1420/course')
  const editor = add(course.contentDocument, 'ueditor_0', 'about:blank')
  const second = add(course.contentDocument, 'ueditor_1', 'about:blank')
  field(root)
  field(second.contentDocument)
  assert.equal(lookup('ueditor_0'), editor)
  assert.equal(resolve(editor, 'ueditor_0').reason, 'not_found')
  const node = field(editor.contentDocument)
  assert.equal(resolve(editor, 'ueditor_0'), node)
  assert.equal(lookup('/course'), course)
  assert.equal(lookup('about:blank'), 'ambiguous')
  assert.equal(lookup('missing'), null)
  course.isConnected = false
  assert.throws(() => resolve(editor, 'ueditor_0'), /ancestor/)
})

test('same-origin, cross-origin and duplicate hints never fall back to the top document', () => {
  const { root, add, field, lookup, resolve } = fixture()
  field(root)
  const cross = add(root, 'frame_content', 'https://child.example.org/chapter/test/home', true)
  assert.equal(lookup('/chapter/test/home'), cross)
  assert.equal(resolve(cross, 'frame_content'), null)
  add(root, 'frame_content', 'about:blank')
  assert.equal(lookup('frame_content'), 'ambiguous')
  assert.equal(lookup('localhost'), null)
  cross.isConnected = false
  assert.throws(() => resolve(cross, 'frame_content'), /changed/)
})

test('native child input verifies identity, focus, full selection, scaling and both hit tests', () => {
  class Tag {}
  const u='https://top.example.com/course'
  let top={}, child={}, node=new Tag(), frame=new Tag()
  const doc={hasFocus:()=>true,activeElement:node,elementFromPoint:()=>node,querySelectorAll:()=>[node]}
  const parent={hasFocus:()=>true,activeElement:frame,elementFromPoint:()=>frame}
  const env={window:child,top,location:{href:u},document:doc,HTMLInputElement:Tag,HTMLTextAreaElement:class{},innerWidth:600,innerHeight:400,getComputedStyle:()=>({visibility:'visible'})}
  doc.defaultView=env
  Object.assign(node, {type:'text',nodeType:1,isConnected:true,ownerDocument:doc,selectionStart:0,selectionEnd:2,value:'ok',
    getAttribute:()=>null,matches:()=>false,closest:()=>null,checkVisibility:()=>true,getClientRects:()=>[node.getBoundingClientRect()],getBoundingClientRect:()=>({left:90,top:40,width:20,height:20})})
  Object.assign(frame, {isConnected:true,ownerDocument:parent,hasAttribute:()=>false,closest:()=>null,checkVisibility:()=>true,getBoundingClientRect:()=>({left:25,top:10,width:1208,height:808})})
  const css={perspective:'none',rotate:'none',scale:'none',offsetPath:'none',transform:'none',paddingTop:'0',paddingLeft:'0',paddingBottom:'0',paddingRight:'0',borderTopWidth:'2px',borderRightWidth:'2px',borderLeftWidth:'2px',borderBottomWidth:'2px',width:'600px',height:'400px',boxSizing:'content-box'}
  const target=script('child_target',env)
  const owner=script('child_owner',{window:top,top,location:{href:u},document:parent,HTMLIFrameElement:Tag,getComputedStyle:()=>css})
  const locate=script('../webview2_input',env)
  assert.equal(locate({by:'css',value:'#workTitle',frame:'/child'},true),node)
  node.type='password';assert.equal(target.call(node,'selected',u).reason,'readonly')
  node.type='text'
  const checked=target.call(node,'selected',u)
  assert.equal(checked.ok,true)
  const point=owner.call(frame,checked,true,u)
  assert.equal(point.x,229);assert.equal(point.y,114)
  assert.equal(target.call(node,'selected',u+'other').reason,'stale')
  node.selectionEnd=1;assert.equal(target.call(node,'selected',u).reason,'selection_changed')
  doc.activeElement=null;assert.equal(target.call(node,'focused',u).reason,'focus_changed')
  doc.activeElement=node;node.closest=()=>node;assert.equal(target.call(node,'check',u).reason,'private_input')
  node.closest=()=>null;doc.elementFromPoint=()=>null;assert.equal(target.call(node,'check',u).reason,'covered')
  parent.activeElement=null;assert.equal(owner.call(frame,checked,true,u).reason,'focus_changed')
  parent.activeElement=frame;parent.elementFromPoint=()=>null;assert.equal(owner.call(frame,checked,true,u).reason,'covered')
  css.rotate='15deg';assert.equal(owner.call(frame,checked,true,u).reason,'invalid')
})
