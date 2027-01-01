import { describe, expect, it, vi } from 'vitest'
import { executeWebsitePackage, type WebsiteHost } from '../../src/services/agent/websiteRuntime/execute'
import { isWebsiteRuntimeToolName, validateWebsiteRuntime, validateWebsiteValue, websiteToolName } from '../../src/services/agent/websiteRuntime/protocol'
import { objectSchema, runtimeBinding, runtimeFixture } from './fixtures/websiteRuntime'

const host = (signal = new AbortController().signal): WebsiteHost => ({
  signal, browserId:'tab', readOnly:()=>false, isActive:()=>true,
  currentUrl:async ()=>'https://academy.example/courses',
  invoke:vi.fn(async ()=>({ok:true,title:'示例课程'})), waitForPage:vi.fn(async ()=>({ok:true,event:'page.loaded'})), delay:vi.fn(async ()=>{}),
})
const code = (body: string) => `var ZErrorSitePackage = { *create({args}) { ${body} } };`
describe('网站运行包 API 2',()=>{
  it('允许经宿主声明的可选对话转写，拒绝非布尔参数和未声明字段', async () => {
    const args = { document:{ frameId:'f', loaderId:'l', url:'https://academy.example/quiz' },
      selector:'audio', language:'en', sources:['https://academy.example/a.mp3'] }
    const run = (fields:string) => {
      const runtime = runtimeFixture(`var ZErrorSitePackage = { *create({features}) {
        yield {op:'media.transcribe',args:{...${JSON.stringify(args)},${fields}}}
        return {title:'done'}
      } };`)
      runtime.tools[0].commands = ['media.transcribe']
      const io = host()
      io.scoped = vi.fn(async () => ({ok:true, transcripts:['hello']}))
      return { result: executeWebsitePackage(runtimeBinding(runtime), {}, io), invoke:io.scoped }
    }
    const current = run('dialogue:features.mediaDialogue')
    await expect(current.result).resolves.toMatchObject({read_only:true})
    expect(current.invoke).toHaveBeenCalledWith('media.transcribe', {...args, dialogue:true})
    await expect(run('').result).resolves.toMatchObject({read_only:true})
    await expect(run('dialogue:1').result).rejects.toThrow('dialogue')
    await expect(run('unknown:true').result).rejects.toThrow('unknown')
  })
  it('仅成功列出当前文档时，宿主可以标记为定位提示，不能当成页面观察', async () => {
    const top = { frameId:'root', loaderId:'live', url:'https://academy.example/assignment' }
    const list = { op:'document.list', args:{} } as const
    const query = { op:'document.query', args:{ document:top, selector:'main', limit:1 } } as const
    const wait = { op:'browser.wait', args:{ ms:200 } } as const
    const invoke = async (ops: (typeof list | typeof query | typeof wait)[], mode = '') => {
      const runtime = runtimeFixture(code(ops.map(op => 'yield ' + JSON.stringify(op) + ';').join('') +
        'return {document_list_only:true};'))
      runtime.tools[0].commands = ['document.list','document.query','browser.wait']
      runtime.tools[0].result = objectSchema({ document_list_only:{ type:'boolean' } })
      const io = host()
      io.documents = () => [top]
      io.scoped = async op => op === 'document.list'
        ? { ok:mode !== 'failed', documents:mode === 'empty' ? [] : [{ ...top, loaderId:mode === 'old' ? 'old' : 'live' }] }
        : { ok:true, nodes:[{visible:true}] }
      return executeWebsitePackage(runtimeBinding(runtime), {}, io)
    }
    expect(await invoke([list])).toMatchObject({ observed:false, read_only:true, document_list_only:true })
    for (const ops of [[], [query], [list, wait], [list, query], [query, list]]) {
      expect((await invoke(ops)).document_list_only).toBeUndefined()
    }
    for (const mode of ['empty','failed','old']) expect((await invoke([list], mode)).document_list_only).toBeUndefined()
  })

  it('只认可同一授权的账号与密码、一次宿主确认的登录点击及跳转后主文档的真实读取', async () => {
    const form = { frameId:'f', loaderId:'form', url:'https://academy.example/login' }
    const landing = { ...form, loaderId:'next', url:'https://academy.example/student' }
    const field = (field:string) => ({ op:'credentials.fill', args:{ document:form, selector:'#'+field, credential_id:'grant', field } } as const)
    const commands = {
      request:{ op:'credentials.request', args:{ document:form } },
      account:field('account'), password:field('password'),
      login:{ op:'document.click', args:{ document:form, selector:'button' } },
      draft:{ op:'document.fill', args:{ document:form, selector:'textarea', text:'draft' } },
      read:{ op:'document.query', args:{ document:landing, selector:'body', limit:1 } },
    } as const
    const standard = ['request','account','password','login','read'] as const
    const invoke = async (steps: readonly (keyof typeof commands)[] = standard, mode = '') => {
      const body = steps.map(key => 'yield ' + JSON.stringify(commands[key]) + ';').join('')
      const runtime = runtimeFixture(code(body + "return {loggedIn:true};"))
      const tool = runtime.tools[0]
      tool.name = mode === 'not_login' ? 'other' : 'login'
      tool.commands = [...new Set(steps.map(key => commands[key].op))]
      tool.result = objectSchema({ loggedIn:{ type:'boolean' } })
      const io = host()
      let current = form
      io.documents = () => [current]
      io.scoped = async op => {
        if (op === 'credentials.request') return { ok:true, credential_id: mode === 'other_grant' ? 'other' : 'grant' }
        if (op === 'credentials.fill') return { ok:true, filled:mode !== 'failed_fill' }
        if (op === 'document.click') {
          if (mode !== 'wrong_landing') current = landing
          return { ok:true, login_target:mode !== 'other_button', dispatched:true, resultUncertain:mode === 'uncertain' }
        }
        return { ok:true, nodes:[{ visible:mode !== 'hidden' }] }
      }
      return executeWebsitePackage(runtimeBinding(runtime), {}, io)
    }
    const confirmed = await invoke()
    expect(confirmed).toMatchObject({ authentication_only:true, read_only:false, observed:true })
    expect(confirmed.navigation_only).toBeUndefined()
    expect(JSON.stringify(confirmed)).not.toContain('grant')
    for (const mode of ['not_login','other_grant','failed_fill','wrong_landing','other_button','uncertain','hidden']) {
      expect((await invoke(standard, mode)).authentication_only, mode).toBeUndefined()
    }
    for (const steps of [
      ['request','account','login','read'], ['request','account','password','login'],
      ['request','account','password','login','login','read'], ['draft', ...standard], [...standard, 'draft','read'],
    ] as const) expect((await invoke(steps)).authentication_only).toBeUndefined()
  })
  it('宿主逐步区分页面导航、真实读页与编辑，不允许未知点击或稍后的导航覆盖写入', async () => {
    const first = { frameId:'f', loaderId:'start', url:'https://academy.example/list' }
    const next = { ...first, loaderId:'next', url:'https://academy.example/work' }
    const commands = {
      read: { op:'document.query', args:{ document:next, selector:'body', limit:1 } },
      navigate: { op:'document.navigate', args:{ document:first, url:next.url } },
      link: { op:'document.click', args:{ document:first, selector:'a' } },
      draft: { op:'document.click', args:{ document:first, selector:'a', effect:'draft' } },
      submit: { op:'document.click', args:{ document:first, selector:'a', effect:'submit' } },
      fill: { op:'document.fill', args:{ document:first, selector:'textarea', text:'draft' } },
      edit: { op:'document.edit', args:{ document:first, edits:[{ action:'click', selector:'li' }] } },
      play: { op:'media.play', args:{ document:first, selector:'video' } },
      select: { op:'document.select', args:{ document:first, selector:'select', index:1 } },
    } as const
    const invoke = async (steps: (keyof typeof commands)[], target = '', landing = '', accepted = true) => {
      const body = steps.map(key => 'yield ' + JSON.stringify(commands[key]) + ';').join('')
      const runtime = runtimeFixture(code(body + "return {title:'done'};"))
      runtime.tools[0].commands = [...new Set(steps.map(key => commands[key].op))]
      const io = host()
      let documents = [first], clicked = false
      io.documents = () => documents
      io.currentUrl = async () => {
        if (clicked && landing === 'frame') documents = [first, { ...next, frameId:'child' }]
        return first.url
      }
      io.popupPending = () => clicked && landing === 'popup'
      io.scoped = async op => {
        if (op !== 'document.click') return { ok:true }
        clicked = true
        if (landing === 'immediate') documents = [next]
        if (landing === 'uncertain') return { ok:true, navigation_target:target, resultUncertain:true }
        return { ok:accepted, navigation_target:target }
      }
      return executeWebsitePackage(runtimeBinding(runtime), {}, io)
    }
    expect(await invoke(['navigate','read'])).toMatchObject({ observed:true, navigation_only:true, read_only:false })
    expect(await invoke(['link','read'], 'tab')).toMatchObject({ observed:true, navigation_only:true, read_only:false })
    expect(await invoke(['link','read'], 'link', 'frame')).toMatchObject({ observed:true, navigation_only:true })
    expect(await invoke(['link','read'], 'link', 'immediate')).toMatchObject({ observed:true, navigation_only:true })
    expect((await invoke(['link','read'], 'tab', 'uncertain')).navigation_only).toBeUndefined()
    for (const op of ['draft','submit'] as const) {
      expect((await invoke([op,'read'], 'link', 'frame')).navigation_only).toBeUndefined()
    }
    expect(await invoke(['read','link'], 'link', 'popup')).toMatchObject({ observed:false, navigation_only:true })
    expect((await invoke(['link','read'], 'link')).navigation_only).toBeUndefined()
    expect((await invoke(['link','read'], '', 'frame')).navigation_only).toBeUndefined()
    expect((await invoke(['link','read'], 'tab', '', false)).navigation_only).toBeUndefined()
    expect((await invoke(['link','navigate','read'], 'link')).navigation_only).toBeUndefined()
    for (const op of ['edit','fill','select','play'] as const) {
      const result = await invoke([op,'navigate','read'])
      expect(result).toMatchObject({ observed:true, read_only:false })
      expect(result.navigation_only).toBeUndefined()
    }
  })

  it('只有实际网页读取才产生宿主观察证据，操作后需要重新读取', async () => {
    for (const [body, observed, readOnly] of [
      ["return {title:'done'};", false, true],
      ["yield {op:'browser.observe',args:{}};return {title:'done'};", true, true],
      ["yield {op:'browser.observe',args:{}};yield {op:'browser.click',args:{ref:'e1'}};return {title:'done'};", false, false],
      ["yield {op:'browser.click',args:{ref:'e1'}};yield {op:'browser.observe',args:{}};return {title:'done'};", true, false],
    ] as const) {
      const runtime = runtimeFixture(code(body))
      runtime.tools[0].commands = ['browser.observe', 'browser.click']
      const io = host(); io.invoke = vi.fn(async () => ({ ok: true, snapshot: '当前网页' }))
      expect(await executeWebsitePackage(runtimeBinding(runtime), {}, io)).toMatchObject({ observed, read_only: readOnly })
    }
  })
  it('执行第三方包的编译产物并通过宿主读取页面',async()=>{
    const runtime = validateWebsiteRuntime(runtimeFixture(),'academy')
    expect(websiteToolName('academy','read_catalog')).toBe('browser_site_academy__read_catalog')
    expect(isWebsiteRuntimeToolName('browser_site_academy__read_catalog')).toBe(true)
    expect(isWebsiteRuntimeToolName('browser_site_graph')).toBe(false)
    const io = host()
    expect(await executeWebsitePackage(runtimeBinding(runtime),{},io)).toMatchObject({ok:true,repository:{id:'academy'},result:{title:'示例课程'}})
    expect(io.invoke).toHaveBeenCalledExactlyOnceWith('browser_get_page',{})
  })
  it('连续回执只作为 JSON 数据传入，脚本异常与执行超时分别报告', async () => {
    const io = host()
    const text = '中文 "引号"\\换行\n' + 'a'.repeat(48000)
    io.invoke = vi.fn(async () => ({ ok: true, snapshot: text }))
    const long = runtimeFixture(code(`
      for (let i = 0; i < 40; i++) {
        const r = yield {op:'browser.observe', args:{}};
        if (!r.snapshot.startsWith('中文') || r.snapshot.length !== ${text.length}) throw Error('bad receipt');
      }
      return {title:'done'};
    `))
    long.tools[0].commands = ['browser.observe']
    await expect(executeWebsitePackage(runtimeBinding(long), {}, io)).resolves.toMatchObject({ result: { title: 'done' } })
    const broken = runtimeFixture(code("yield {op:'browser.observe',args:{}};throw Error('private text');"))
    broken.tools[0].commands = ['browser.observe']
    await expect(executeWebsitePackage(runtimeBinding(broken), {}, io)).rejects.toThrow(/^网站脚本第 2 步执行失败。$/)
  })
  it('隔离编译脚本，限制 CPU 并验证产物哈希',async()=>{
    const runtime = runtimeFixture(code('while(true) {}'))
    await expect(executeWebsitePackage(runtimeBinding(runtime),{},host())).rejects.toThrow(/超时/)
    runtime.bundle.code += ' '
    await expect(executeWebsitePackage(runtimeBinding(runtime),{},host())).rejects.toThrow(/哈希/)
    await expect(executeWebsitePackage(runtimeBinding(runtimeFixture(code("return {title:typeof process + ':' + typeof fetch + ':' + typeof window};"))),{},host()))
      .resolves.toMatchObject({result:{title:'undefined:undefined:undefined'}})
  })
  it('拒绝不兼容 API、重名、未知 schema 和伪装的跨包名称',()=>{
    expect(()=>validateWebsiteRuntime({...runtimeFixture(),apiVersion:99},'academy')).toThrow()
    const runtime = runtimeFixture()
    runtime.tools.push(runtime.tools[0])
    expect(()=>validateWebsiteRuntime(runtime,'academy')).toThrow(/重名/)
    const invalid=runtimeFixture();invalid.tools[0].parameters=objectSchema({value:{$ref:'file:///secret'}})
    expect(()=>validateWebsiteRuntime(invalid,'academy')).toThrow(/schema/)
    expect(()=>websiteToolName('academy','../browser_click')).toThrow()
    expect(()=>validateWebsiteValue({value:1},objectSchema({value:{type:'null'}}),'数据')).toThrow()
    expect(()=>validateWebsiteValue(JSON.parse('{"__proto__":{"ref":"other"}}'),objectSchema(),'数据')).toThrow()
    expect(()=>validateWebsiteValue({},objectSchema({constructor:{type:'string'}}),'数据')).toThrow()
  })
  it('网站数据按自身 schema 校验，保留合法数组和标量，也检查数组内的每一项', () => {
    const schema = { type: 'array', minItems: 1, items: { type: 'integer' } }
    expect(() => validateWebsiteValue([1, 2], schema, '批次')).not.toThrow()
    expect(() => validateWebsiteValue([1, '2'], schema, '批次')).toThrow(/\[1\]/)
    expect(() => validateWebsiteValue([], schema, '批次')).toThrow()
    expect(() => validateWebsiteValue(false, { type: 'boolean' }, '状态')).not.toThrow()
    expect(() => validateWebsiteValue(null, { type: 'null' }, '空结果')).not.toThrow()
  })
  it('在执行前拒绝未声明能力、越界参数和跨域操作',async()=>{
    for(const body of [
      "yield {op:'secure_read',args:{}};",
      "yield {op:'browser.observe',args:{browserId:'other'}};",
      "yield {op:'browser.navigate',args:{url:'https://other.example/'}};",
    ]){
      const runtime=runtimeFixture(code(body));runtime.tools[0].commands=['browser.observe','browser.navigate']
      const io=host()
      await expect(executeWebsitePackage(runtimeBinding(runtime),{},io)).rejects.toThrow()
      expect(io.invoke).not.toHaveBeenCalled()
    }
  })
  it('按实际命令实施只读限制，包无法把点击声明成只读',async()=>{
    const runtime=runtimeFixture(code("yield {op:'browser.click',args:{ref:'e1'}};"))
    runtime.tools[0].commands=['browser.click']
    const io=host();io.readOnly=()=>true
    await expect(executeWebsitePackage(runtimeBinding(runtime),{},io)).rejects.toThrow(/只允许/)
    expect(io.invoke).not.toHaveBeenCalled()
  })
  it('固定执行版本，更新当前对象也不改变运行中的代码',async()=>{
    const runtime=runtimeFixture();const original=runtime.bundle.sha256
    const io=host()
    io.invoke=vi.fn(async()=>{
      runtime.bundle.code=code("return {title:'新版本'};")
      runtime.bundle.sha256='b'.repeat(64)
      return {title:'原任务'}
    })
    expect(await executeWebsitePackage(runtimeBinding(runtime),{},io)).toMatchObject({repository:{sha256:original},result:{title:'原任务'}})
  })
  it('从显式检查点重新进入状态机，读到实际页面之前不能操作或直接完成',async()=>{
    const runtime=runtimeFixture("var ZErrorSitePackage={*create({resume}){const page=yield {op:'browser.observe',args:{}};return {title:resume.state.phase+':'+page.title};}};")
    const observed=host();observed.invoke=vi.fn(async()=>({ok:true,title:'示例课程',snapshot:'当前实际页面'}))
    expect(await executeWebsitePackage(runtimeBinding(runtime),{},observed,{state:{phase:'核对'}})).toMatchObject({result:{title:'核对:示例课程'}})
    const failed=host();failed.invoke=vi.fn(async()=>({error:'页面读取失败'}))
    await expect(executeWebsitePackage(runtimeBinding(runtime),{},failed,{state:{phase:'核对'}})).rejects.toThrow('必须先核对')
    for(const body of ["yield {op:'browser.click',args:{ref:'e1'}};", "return {title:'完成'};", "yield {op:'workflow.checkpoint',args:{state:{phase:'done'}}};"]){
      const invalid=runtimeFixture(code(body));invalid.tools[0].commands=['browser.click','workflow.checkpoint']
      const io=host();io.checkpoint=vi.fn(async()=>({ok:true}))
      await expect(executeWebsitePackage(runtimeBinding(invalid),{},io,{state:{phase:'pending'}})).rejects.toThrow(/恢复/)
      expect(io.invoke).not.toHaveBeenCalled();expect(io.checkpoint).not.toHaveBeenCalled()
    }
  })
  it('原生请求未返回时取消也会退出沙箱，晚到的结果不会恢复流程',async()=>{
    const control=new AbortController(), io=host(control.signal)
    let reply!: (value:Record<string,unknown>)=>void
    io.invoke=vi.fn(()=>new Promise(resolve=>{reply=resolve}))
    const pending=executeWebsitePackage(runtimeBinding(),{},io)
    await vi.waitFor(()=>expect(io.invoke).toHaveBeenCalledOnce())
    const rejected=expect(pending).rejects.toMatchObject({name:'AbortError'})
    control.abort()
    await rejected
    reply({title:'晚到的数据'})
    await Promise.resolve()
    expect(io.invoke).toHaveBeenCalledOnce()
  })
  it('卸载或取消后不再执行下一条命令，也不重放前面的动作',async()=>{
    const runtime=runtimeFixture(code("yield {op:'browser.observe',args:{}}; yield {op:'browser.observe',args:{}}; return {title:'完成'};"))
    for(const cancel of ['uninstall','abort']){
      let active=true;const control=new AbortController();const io=host(control.signal)
      io.isActive=()=>active
      io.invoke=vi.fn(async()=>{if(cancel==='abort')control.abort();else active=false;return {title:'旧页'}})
      await expect(executeWebsitePackage(runtimeBinding(runtime),{},io)).rejects.toThrow()
      expect(io.invoke).toHaveBeenCalledTimes(1)
    }
  })
  it('拒绝越界页面、重定向后的数据和不符合结果 schema 的回执',async()=>{
    const io=host();io.currentUrl=async()=>'https://other.example/'
    await expect(executeWebsitePackage(runtimeBinding(),{},io)).rejects.toThrow(/域名范围/)
    expect(io.invoke).not.toHaveBeenCalled()
    const redirected=host()
    redirected.currentUrl=vi.fn().mockResolvedValueOnce('https://academy.example/').mockResolvedValue('https://other.example/')
    await expect(executeWebsitePackage(runtimeBinding(),{},redirected)).rejects.toThrow(/域名范围/)
    expect(redirected.invoke).toHaveBeenCalledOnce()
    const bad=host();bad.invoke=async()=>({title:1})
    await expect(executeWebsitePackage(runtimeBinding(),{},bad)).rejects.toThrow(/结果无效/)
  })
})
