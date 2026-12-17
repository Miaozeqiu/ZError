import { beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { cliAttachment, grantAttachments, selectedDocument } from '../../src/services/agent/attachmentGrants'
import { describeFileAttachments } from '../../src/services/agent/folderTokens'
import { readLocalFileRange, clearFileCaches } from '../../src/services/agent/import'
import type { ChatToolContext } from '../../src/services/agent/toolContext'
import { validateCliRequest } from '../../src/services/cli/contracts'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const grant = vi.mocked(invoke)
const signal = new AbortController().signal
const file = (name: string) => cliAttachment('/synthetic/example/' + name)
const context = (...files: ReturnType<typeof file>[]) =>
  ({
    attachedFiles: () => files,
    sessionId: 'child',
    parentSessionId: 'authorized',
    abort: signal,
  }) as ChatToolContext

beforeEach(() => {
  vi.resetAllMocks()
  clearFileCaches()
})
it('用户选中附件才签发，模型只看到名称和引用，子任务复用父会话权限', async () => {
  grant.mockResolvedValueOnce('opaque-A').mockResolvedValueOnce('opaque-B')
  const files = [file('A.docx'), file('B.csv')]
  await grantAttachments('authorized', files, signal)
  expect(grant).toHaveBeenCalledTimes(2)
  expect(grant).toHaveBeenCalledWith('grant_agent_document', { sessionId: 'authorized', path: files[0].filePath })
  const prompt = describeFileAttachments(files)
  expect(prompt).toContain('opaque-A')
  expect(prompt).not.toContain('/synthetic/')
  const ctx = context(...files)
  expect(() => selectedDocument({}, ctx)).toThrow(/多个附件/)
  expect(() => selectedDocument({ path: files[0].filePath }, ctx)).toThrow(/路径/)
  expect(() => selectedDocument({ file_id: 'other-session' }, ctx)).toThrow(/未找到/)
  expect(selectedDocument({ file_id: 'opaque-A' }, ctx)).toEqual({
    fileName: 'A.docx',
    fileId: 'opaque-A',
    sessionId: 'authorized',
  })
})
it('未经授权的历史附件不会仅凭路径自动获得权限，取消发送不再授权', async () => {
  const attachment = file('notes.txt')
  expect(() => selectedDocument({}, context(attachment))).toThrow(/重新附加/)
  const abort = new AbortController()
  abort.abort()
  await expect(grantAttachments('authorized', [attachment], abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(grant).not.toHaveBeenCalled()
})
it('缓存命中前仍检查授权，撤销后不返回已有内容', async () => {
  const ref = { fileName: 'test.txt', fileId: 'id', sessionId: 'authorized' }
  grant.mockImplementation(async (cmd, args: any) => {
    expect(cmd).toBe('read_agent_document')
    expect(args).not.toHaveProperty('path')
    return args.action === 'stat_local_file' ? { size: 8, modified: 1 } : '示例文本'
  })
  expect(await readLocalFileRange(ref, 0, 0)).toMatchObject({ content: '示例文本' })
  grant.mockRejectedValueOnce(new Error('授权已失效'))
  await expect(readLocalFileRange(ref, 0, 0)).rejects.toThrow(/失效/)
})
it('CLI 文件参数只能顶层显式指定，禁止替换原引用或混用未知路径', () => {
  expect(() => validateCliRequest('agent.run', { text: '导入', file: '/synthetic/A.txt' })).not.toThrow()
  expect(() => validateCliRequest('tools.run', { name: 'get_file_info', file: '/synthetic/A.txt', args: {} })).not.toThrow()
  expect(() =>
    validateCliRequest('tools.run', { name: 'read_range', file: '/synthetic/A.txt', args: { file_id: 'id' } }),
  ).toThrow(/混用/)
  expect(() => validateCliRequest('tools.run', { name: 'list_folders', file: '/synthetic/A.txt', args: {} })).toThrow(
    /文档读取/,
  )
  expect(() => cliAttachment('/synthetic/program.exe')).toThrow(/文档/)
})
