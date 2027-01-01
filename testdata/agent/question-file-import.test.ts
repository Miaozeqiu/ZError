vi.mock('../../src/services/agent/importTemplateOffers',()=>({offerImportedTemplate:vi.fn(async()=>({status:'disabled'}))}))
import { saveQuestions } from '../../src/services/agent/quizTools'
import { getQuickJS } from '../../src/services/script/quickjs'
import { readFileSync } from 'node:fs'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { fileImportToolHandlers } from '../../src/services/agent/toolHandlers/fileImport'
import { clearFileCaches } from '../../src/services/agent/import'
import { clearQuestionImportResults, questionImportResult, stageQuestionImport } from '../../src/services/agent/questionImport'
import { databaseService } from '../../src/services/app/database'
import { addQuestion } from '../../src/services/app/database/questions'
import { verifiedImportTemplateSource } from '../../src/services/agent/importTemplateSources'
import { associateQuestionsToKnowledge } from '../../src/services/study/questionKnowledge'
import { validateToolCall } from '../../src/services/agent/core/tools'
import { FOLDER_QUESTION_TOOLS } from '../../src/services/agent/toolDefs/folderQuestionTools'
import { PRACTICE_QUIZ_TOOLS } from '../../src/services/agent/toolDefs/practiceQuizTools'
import type { ChatToolContext } from '../../src/services/agent/toolContext'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('../../src/services/app/database/env', () => ({ isTauri: () => true }))
vi.mock('../../src/services/app/database', () => ({ databaseService: { addQuestion: vi.fn(), getFolders: vi.fn() } }))
vi.mock('../../src/services/study/questionKnowledge', () => ({ associateQuestionsToKnowledge: vi.fn() }))
const script = readFileSync('testdata/agent/fixtures/questionDocumentScript.js', 'utf8')
let rows: any[] = []
let failAt = Infinity
let afterSave: (()=>void) | undefined
const paragraphs = ['题库概览', ...Array.from({ length: 225 }, (_, i) => [`${i + 1}. 测试题目${i+1}？`, 'A. 甲', 'B. 乙✓', '【答案】B【解析】依据原文']).flat()]
const context = (signal = new AbortController().signal): ChatToolContext => ({
  sessionId: 'import-test', assistantId: 'test-message', abort: signal,
  browserId: () => '', attachment: () => ({ kind: 'file', filePath: 'fixture.docx', fileId: 'fixture', fileName: 'fixture.docx', folderId: 7 }),
  folders: () => [], studySubjectId: () => undefined,
  setStudySubject: vi.fn(), markDrawingGraph: vi.fn(), scheduleEval: vi.fn(),
})
const call = async (name: string, args: object, ctx = context()) => JSON.parse(await fileImportToolHandlers[name]({ call: { name, arguments: JSON.stringify(args) } as any, args, ctx }))
beforeAll(async () => { await getQuickJS() })

it('来源只能是实际附件，脚本结果与分批写入返回同一附件标识，续传不能改写来源', async () => {
  const read = await call('read_range', { start: 0, end: 0, for_import: true })
  expect(read).toMatchObject({ file_id: 'fixture', for_import: true })
  const questions = [{ question: '示例题', answer: 'A' }]
  const parsed = await call('run_file_script', { code: 'return ' + JSON.stringify(questions), for_import: true })
  const { result_id } = parsed
  expect(parsed).toMatchObject({ file_id: 'fixture', for_import: true })
  await expect(call('save_questions', { result_id, file_id: 'different' })).rejects.toThrow('附件')
  await expect(call('save_questions', { questions, file_id: 'different' })).rejects.toThrow('附件')
  expect(rows).toHaveLength(0)
  expect(await call('save_questions', { result_id })).toMatchObject({ complete: true, file_id: 'fixture' })
  expect(await call('save_questions', { questions, file_id: 'fixture' })).toMatchObject({ complete: true, file_id: 'fixture' })
})
beforeEach(() => {
  clearFileCaches(); clearQuestionImportResults('import-test'); rows = []; failAt = Infinity; afterSave = undefined
  vi.stubGlobal('window', { dispatchEvent: vi.fn() })
  vi.stubGlobal('CustomEvent', class { constructor(public type: string, public detail?: any) {} })
  vi.mocked(invoke).mockImplementation(async (name, args: any) => args.action === 'stat_local_file' ? { size: 84000 } as any : paragraphs.slice(args.start, args.end + 1) as any)
  vi.mocked(databaseService.getFolders).mockResolvedValue([{ id: 7, name: '目标文件夹' }] as any)
  vi.mocked(databaseService.addQuestion).mockImplementation(async item => {
    if (rows.length === failAt) throw new Error('测试写入失败')
    const row = { ...item, id: rows.length + 1 }; rows.push(row); afterSave?.(); return row as any
  })
  vi.mocked(associateQuestionsToKnowledge).mockReset().mockResolvedValue({ linked: 0, created: 0, skipped: 0, links: [] })
})
describe('文件 → Agent 脚本或逐批工具 → 题库', () => {
  it('分批保存可以沿用唯一来源，但来源不唯一或授权已切换时必须先消歧', async () => {
    const questions = [{ question: '分批来源校验', answer: 'B' }]
    for (const sources of [['fixture', 'next'], ['stale']]) {
      await expect(call('save_questions', { questions }, { ...context(), importSources: () => sources })).rejects.toThrow('file_id')
    }
    expect(rows).toHaveLength(0)
    const ctx = { ...context(), importSources: () => ['fixture'] }
    const result = await call('save_questions', { questions }, ctx)
    expect(result).toMatchObject({ complete: true, file_id: 'fixture' })
    const retried = await call('save_questions', { questions, file_id: 'fixture' }, ctx)
    expect(retried.result_id).toBe(result.result_id)
    expect(rows).toHaveLength(1)
  })
  it('注册真实可调用的脚本/批量工具，schema 拦截超批量', () => {
    const registry = [...FOLDER_QUESTION_TOOLS, ...PRACTICE_QUIZ_TOOLS]
    expect(validateToolCall(registry, { name:'run_file_script', arguments:JSON.stringify({ code:script }) } as any)).toBeUndefined()
    expect(validateToolCall(registry, { name:'save_questions', arguments:'{"result_id":"opaque-id"}' } as any)).toBeUndefined()
    expect(validateToolCall(registry, { name:'save_questions', arguments:JSON.stringify({ questions:Array(21).fill({question:'题',answer:'A'}) }) } as any)).toContain('数量超出')
  })
  it('脚本解析全部 225 题，回执不含全文；核对后实际保存，再调用不重复写入', async () => {
    expect(await call('get_file_info', {})).toMatchObject({ total: paragraphs.length })
    expect(await call('read_range', { start: 0, end: 8 })).toMatchObject({ start:0, hasMore:true })
    const parsed = await call('run_file_script', { code: script })
    expect(parsed).toMatchObject({ count:225, saved:0, missing_answers:0 })
    expect(parsed.preview).toHaveLength(2); expect(JSON.stringify(parsed).length).toBeLessThan(2000)
    expect(rows).toHaveLength(0)
    const result = await call('save_questions', { result_id: parsed.result_id })
    expect(result).toMatchObject({ saved:225, total_saved:225, remaining:0, complete:true, folderId:7 })
    expect(rows).toHaveLength(225)
    expect(rows[224]).toMatchObject({ content:'测试题目225？', options:'A. 甲\nB. 乙', answer:'B', folderId:7 })
    expect(await call('save_questions', { result_id: parsed.result_id })).toMatchObject({ saved:0, total_saved:225, complete:true })
    expect(rows).toHaveLength(225)
  })
  it('分段识题后多批保存，同样只写入有效的指定目标', async () => {
    const items = Array.from({ length:43 }, (_, i) => ({ question:`批次题${i}`, answer: i === 0 ? '' : 'A' }))
    const ctx = { ...context(), currentFileRanges: () => items.map(item => item.question) }
    for (let i=0;i<items.length;i+=20) expect((await call('save_questions', { questions:items.slice(i,i+20),folder_id:7 }, ctx)).complete).toBe(true)
    expect(rows).toHaveLength(43); expect(rows[0]).toMatchObject({ answer: '', isAi: 0 })
    await expect(call('save_questions', { questions:[{question:'新题',answer:'A'}],folder_id:99 })).rejects.toThrow('找不到目标')
    expect(rows).toHaveLength(43)
  })
  it('文档题经真实入库适配器保留空答案，生成题仍交给原生 AI 校验', async () => {
    vi.mocked(databaseService.addQuestion).mockImplementation(addQuestion)
    const inputs: any[] = []
    vi.mocked(invoke).mockImplementation(async (name, args: any) => {
      expect(name).toBe('add_question')
      inputs.push(args)
      return { id: inputs.length } as any
    })
    const questions = [{ question: '无原文答案', answer: '' }, { question: '原文有答案', answer: 'A' }]
    const parsed = stageQuestionImport('import-test', questions)
    expect(await call('save_questions', { result_id: parsed.result_id })).toMatchObject({ complete: true, missing_answers: 1 })
    const ctx = { ...context(), currentFileRanges: () => ['1. 无原', '文 答案\n2. 原文有答案 A'] }
    expect(await call('save_questions', { questions }, ctx)).toMatchObject({ complete: true, missing_answers: 1 })
    await saveQuestions([{ question: '生成练习题', answer: '' }], 7)
    await call('save_questions', { questions: [{ question: '未在材料中出现的题', answer: '' }] }, ctx)
    // 附件还在，后续回合却没有读取记录，不能继承文档来源。
    await call('save_questions', { questions }, { ...context(), assistantId: 'new-turn' })
    expect(inputs.map(item => [item.answer, item.isAi])).toEqual([
      ['', false], ['A', false], ['', false], ['A', true], ['', true], ['', true], ['', true], ['A', true],
    ])
  })
  it('验证失败不丢弃坏题后假报成功，也不静默导入前 20 道', async () => {
    await expect(call('save_questions', { questions:[{question:'好题',answer:'A'}, {question:'缺答案字段'}] })).rejects.toThrow('第 2')
    await expect(call('save_questions', { questions:Array(21).fill({question:'题',answer:'A'}) })).rejects.toThrow('1–20')
    await expect(call('save_questions', {})).rejects.toThrow('只能提供一个')
    await expect(call('run_file_script', { code:'return []' })).rejects.toThrow('数组')
    expect(rows).toHaveLength(0)
  })
  it('数据库中途失败明确回报已保存数，同一结果续传不会重复', async () => {
    const parsed = await call('run_file_script', { code:script }); failAt = 41
    expect(await call('save_questions', { result_id:parsed.result_id })).toMatchObject({ saved:41,total_saved:41,remaining:184,complete:false,error:'测试写入失败' })
    failAt = Infinity
    expect(await call('save_questions', { result_id:parsed.result_id })).toMatchObject({ saved:184,total_saved:225,complete:true })
    expect(new Set(rows.map(row=>row.content)).size).toBe(225)
  })
  it('直接分批写入中途失败，用同一引用在原目录续传并保持幂等', async () => {
    const questions = Array.from({ length: 20 }, (_, i) => ({ question: `批次第${i + 1}题`, answer: 'A' }))
    failAt = 6
    const partial = await call('save_questions', { questions, folder_id: 7 })
    expect(partial).toMatchObject({
      result_id: expect.any(String), saved: 6, total_saved: 6, remaining: 14, complete: false, next_index: 6,
    })
    expect(partial.message).toContain(partial.result_id)
    expect(partial.message).toContain('原文件夹续传')
    const resume = { result_id: partial.result_id }
    failAt = Infinity
    vi.mocked(databaseService.getFolders).mockResolvedValue([{ id: 7, name: '目标文件夹' }, { id: 8, name: '其他文件夹' }] as any)
    await expect(call('save_questions', { ...resume, folder_id: 8 })).rejects.toThrow('绑定原文件夹')
    await expect(call('save_questions', resume, { ...context(), sessionId: 'other' })).rejects.toThrow('不属于当前对话')
    expect(await call('save_questions', resume, { ...context(), attachment: () => null })).toMatchObject({
      ...resume, folderId: 7, saved: 14, total_saved: 20, remaining: 0, complete: true,
    })
    expect(await call('save_questions', resume)).toMatchObject({ ...resume, saved: 0, total_saved: 20, complete: true })
    expect(rows.map(item => item.content)).toEqual(questions.map(item => item.question))
  })
  it('直接分批续传沿用首次核对的材料来源，生成题不能借新回合的原文放宽校验', async () => {
    const questions = [{ question: '已完成', answer: 'A' }, { question: '材料题', answer: '' }, { question: '生成题', answer: '' }]
    failAt = 1
    const { result_id } = await call('save_questions', { questions }, { ...context(), currentFileRanges: () => ['材料题'] })
    vi.mocked(databaseService.addQuestion).mockImplementation(async item => {
      if (item.isAi && !item.answer) throw new Error('AI处理结果答案为空，不保存题目')
      rows.push(item)
      return { ...item, id: rows.length } as any
    })
    const next = { ...context(), currentFileRanges: () => ['生成题'] }
    const result = await call('save_questions', { result_id }, next)
    expect(result).toMatchObject({
      result_id, saved: 1, total_saved: 2, remaining: 1, error: expect.stringContaining('答案为空'), complete: false,
    })
    expect(await call('save_questions', { result_id }, next)).toMatchObject({ saved: 0, total_saved: 2, complete: false })
    expect(rows.map(item => item.content)).toEqual(['已完成', '材料题'])
  })
  it('脚本额度用满仍可分批导入，多个成功批次不占用待保存额度', async () => {
    const questions = [{ question: '脚本待保存', answer: 'C' }]
    const pending = Array.from({ length: 8 }, () => stageQuestionImport('import-test', questions))
    for (let i = 0; i < 10; i++) {
      const result = await call('save_questions', { questions: [{ question: `直接写入${i}`, answer: 'A' }] })
      expect(result).toMatchObject({ complete: true, saved: 1 })
    }
    for (const { result_id } of pending) expect(questionImportResult('import-test', result_id).completed).toBe(false)
    expect(rows).toHaveLength(10)
  })
  it('取消保存后保留真实进度，可用新请求继续', async () => {
    const parsed = await call('run_file_script', { code:script }); const controller = new AbortController()
    afterSave = () => { if (rows.length === 9) controller.abort() }
    expect(await call('save_questions', { result_id:parsed.result_id }, context(controller.signal))).toMatchObject({ total_saved:9,complete:false,error:'导入已停止' })
    afterSave = undefined
    expect(await call('save_questions', { result_id:parsed.result_id })).toMatchObject({ saved:216,total_saved:225,complete:true })
  })
  it('图谱关联失败不重导已经入库的题目；跨会话和重复并发调用被拒绝', async () => {
    const parsed = await call('run_file_script', { code:script })
    expect(() => questionImportResult('another-session', parsed.result_id)).toThrow('不属于当前对话')
    vi.mocked(associateQuestionsToKnowledge).mockRejectedValueOnce(new Error('关联暂不可用'))
    const saving = call('save_questions', { result_id:parsed.result_id })
    await expect(call('save_questions', { result_id:parsed.result_id })).rejects.toThrow('正在保存')
    expect(await saving).toMatchObject({ saved:225,complete:true,warning:expect.stringContaining('关联失败') })
    expect(await call('save_questions', { result_id:parsed.result_id })).toMatchObject({ saved:0,complete:true })
  })
  it('普通出题流程仍抛出保存错误，不把失败的题目当作已保存', async () => {
    failAt=0
    await expect(saveQuestions([{question:'练习题',answer:'A'}],7)).rejects.toThrow('测试写入失败')
    expect(rows).toHaveLength(0)
  })
  it('待保存结果容量有界，清理后释放；禁止改目标续传', async () => {
    const ids = Array.from({ length:8 }, () => stageQuestionImport('import-test', [{question:'题目',answer:'A'}]).result_id)
    expect(() => stageQuestionImport('import-test', [{question:'题目',answer:'A'}])).toThrow('结果过多')
    await call('save_questions', {result_id:ids[0]})
    vi.mocked(databaseService.getFolders).mockResolvedValue([{id:8,name:'另一个文件夹'}] as any)
    await expect(call('save_questions',{result_id:ids[0],folder_id:8})).rejects.toThrow('绑定原文件夹')
    clearQuestionImportResults('import-test')
    expect(() => questionImportResult('import-test', ids[0])).toThrow('不存在')
  })
  it('已完成的脚本不挤占待保存额度，回执仍可重放，算法仍可单独保存', async () => {
    const source = { code: script, name: '试题排版', description: '', extensions: ['docx'] }
    const questions = [{ question: '第一题', answer: 'A' }, { question: '第二题', answer: '' }]
    const ids: string[] = []
    for (let i = 0; i < 9; i++) {
      const { result_id } = stageQuestionImport('import-test', questions, source)
      ids.push(result_id)
      expect(await call('save_questions', { result_id })).toMatchObject({ saved: 2, complete: true })
    }
    const first = ids[0]
    expect(questionImportResult('import-test', first)).toMatchObject({ questions: [], questionIds: [], total: 2 })
    expect(await verifiedImportTemplateSource('import-test', first)).toEqual({ source, count: 2 })
    expect(await call('save_questions', { result_id: first })).toMatchObject({
      saved: 0, total_saved: 2, total: 2, next_index: 2, missing_answers: 1, remaining: 0, complete: true,
    })
    expect(rows).toHaveLength(18)
    expect(() => questionImportResult('other', first)).toThrow('不属于当前对话')
    for (let i = 0; i < 8; i++) stageQuestionImport('import-test', questions)
    expect(() => stageQuestionImport('import-test', questions)).toThrow('结果过多')
  })
  it('模板处理失败后允许重试，重试只处理模板，不重复写入题目', async () => {
    const { offerImportedTemplate } = await import('../../src/services/agent/importTemplateOffers')
    vi.mocked(offerImportedTemplate).mockClear().mockRejectedValueOnce(new Error('本地存储暂不可用'))
    const { result_id } = stageQuestionImport('import-test', [{ question: '原文', answer: 'A' }], {
      code: script, name: '试题排版', description: '', extensions: ['docx'],
    })
    expect(await call('save_questions', { result_id })).toMatchObject({ complete: true, template: { status: 'failed' } })
    expect(questionImportResult('import-test', result_id).completed).toBe(false)
    expect(await call('save_questions', { result_id })).toMatchObject({ saved: 0, total_saved: 1, complete: true })
    expect(questionImportResult('import-test', result_id).completed).toBe(true)
    expect(offerImportedTemplate).toHaveBeenCalledTimes(2)
    expect(rows).toHaveLength(1)
  })
  it('大量已完成的回执不会挤掉部分写入的检查点', async () => {
    const questions = [{ question: '第一道', answer: 'A' }, { question: '第二道', answer: 'B' }]
    const partial = stageQuestionImport('import-test', questions)
    failAt = 1
    expect(await call('save_questions', partial)).toMatchObject({ complete: false, saved: 1 })
    failAt = Infinity
    const ids: string[] = []
    for (let index = 0; index < 130; index++) {
      const { result_id } = stageQuestionImport('import-test', [questions[0]])
      await call('save_questions', { result_id })
      ids.push(result_id)
    }
    expect(() => questionImportResult('import-test', ids[0])).toThrow('已过期')
    expect(await call('save_questions', { result_id: ids.at(-1) })).toMatchObject({ complete: true, saved: 0 })
    expect(await call('save_questions', partial)).toMatchObject({ complete: true, saved: 1, total_saved: 2 })
    expect(rows.at(-1).content).toBe('第二道')
  })
})

it('没有关联目标时要求 Agent 自行查看和创建本地目录，不静默写入默认目录',async()=>{
  const ctx=context();ctx.attachment=()=>({kind:'file',fileName:'fixture.docx',filePath:'fixture.docx'})
  await expect(call('save_questions',{questions:[{question:'题目',answer:'A'}]},ctx)).rejects.toThrow('自行选择目标')
  expect(rows).toHaveLength(0)
})

it('脚本解析或部分写入时不出现模板保存选择，实际完整入库后只提出一次',async()=>{
  const {offerImportedTemplate}=await import('../../src/services/agent/importTemplateOffers')
  vi.mocked(offerImportedTemplate).mockClear()
  const parsed=await call('run_file_script',{code:script,template_name:'编号题目',template_description:'按题号和答案段落提取'})
  expect(offerImportedTemplate).not.toHaveBeenCalled()
  failAt=10
  await call('save_questions',{result_id:parsed.result_id})
  expect(offerImportedTemplate).not.toHaveBeenCalled()
  failAt=Infinity
  await call('save_questions',{result_id:parsed.result_id})
  expect(offerImportedTemplate).toHaveBeenCalledExactlyOnceWith('import-test','test-message',parsed.result_id,expect.objectContaining({code:script,name:'编号题目',extensions:['docx']}))
  await call('save_questions',{result_id:parsed.result_id});expect(offerImportedTemplate).toHaveBeenCalledOnce()
})

it('已保存模板可以按引用执行，先校验适用格式再解析，不能混传 code',async()=>{
  const templates=await import('../../src/services/agent/importTemplates')
  const get=vi.spyOn(templates,'getImportTemplate').mockResolvedValue({id:'saved-parser',name:'已保存排版',description:'编号与答案段落',extensions:['docx'],code:script,createdAt:1,updatedAt:1})
  try {
    const parsed=await call('run_file_script',{template_id:'saved-parser'})
    expect(parsed.count).toBe(225)
    expect(questionImportResult('import-test',parsed.result_id).source).toMatchObject({templateId:'saved-parser',code:script})
    await expect(call('run_file_script',{template_id:'saved-parser',code:script})).rejects.toThrow('只能提供一个')
    const other = context()
    other.attachment = () => ({kind:'file',filePath:'other.csv', fileId:'csv-test',fileName:'other.csv'})
    await expect(call('run_file_script',{template_id:'saved-parser',file_id:'csv-test'},other)).rejects.toThrow('不适用于')
  } finally { get.mockRestore() }
})

it('停止后即使跨模型轮次原样重发，沿用原目标的批次并只写余下的行',async()=>{
  const controller = new AbortController()
  const batch = { questions: [{question:'第一题',answer:'A'},{question:'第二题',answer:'B'}] }
  const receipts: any[] = []
  const extra = { importGoalId: 'goal-1', checkpointImport: async (r:any) => { receipts.push(r) } }
  afterSave = () => controller.abort()
  const paused = await call('save_questions', batch, {...context(controller.signal), ...extra})
  expect(receipts[0]).toMatchObject({total_saved:0,remaining:2})
  expect(receipts[1]).toMatchObject({result_id:paused.result_id,total_saved:1,remaining:1})
  afterSave = undefined
  const next = {...context(), ...extra, assistantId:'another'}
  expect(await call('save_questions', batch, next)).toMatchObject({result_id:paused.result_id,saved:1,complete:true})
  expect(rows.map(item=>item.content)).toEqual(['第一题','第二题'])
  expect(rows.map(item=>item.importRow.position)).toEqual([0,1])
  expect(await call('save_questions', batch, next)).toMatchObject({saved:0,complete:true})
  expect(await call('save_questions', batch, {...next,importGoalId:'goal-2'})).toMatchObject({saved:2})
})

it('写前检查点失败不派发入库',async()=>{
  const ctx = {...context(),checkpointImport:async()=>{throw new Error('存储失败')}}
  await expect(call('save_questions',{questions:[{question:'一',answer:'A'}]},ctx)).rejects.toThrow('存储失败')
  expect(rows).toHaveLength(0)
})
