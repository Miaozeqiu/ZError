import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ensureModel } from './models.mjs'
import { score, scoringUnits } from './scoring.mjs'

test('中文评分统一繁简，日语保留假名，中英混说按汉字和英文单词计数', () => {
  assert.deepEqual(score('這是語音。', '这是语音', 'zh'), { edits: 0, referenceUnits: 4 })
  assert.deepEqual(score('音声です。', '音声だ', 'ja'), { edits: 2, referenceUnits: 4 })
  assert.deepEqual(scoringUnits('打开 GitHub，please don’t close', 'mixed'),
    ['打', '开', 'github', 'please', "don't", 'close'])
  assert.deepEqual(score('打开 GitHub。', '', 'mixed'), { edits: 3, referenceUnits: 3 })
})

test('首次下载校验模型，缓存离线复用，校验失败不会留下可用模型', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'zerror-speech-model-test-'))
  const contents = Buffer.from('test model')
  let requests = 0
  const server = createServer((_request, response) => {
    requests += 1
    response.end(contents)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const spec = {
      file: 'test.bin',
      url: `http://127.0.0.1:${server.address().port}/model`,
      bytes: contents.length,
      sha256: createHash('sha256').update(contents).digest('hex'),
    }
    await assert.rejects(ensureModel('test', cache, { spec, offline: true }), /还未下载/)
    assert.equal(requests, 0)
    const directory = await ensureModel('test', cache, { spec })
    assert.deepEqual(await readFile(join(directory, spec.file)), contents)
    assert.equal(await ensureModel('test', cache, { spec, offline: true }), directory)
    assert.equal(requests, 1)

    const badSpec = { ...spec, sha256: '0'.repeat(64) }
    await assert.rejects(ensureModel('bad', cache, { spec: badSpec }), /校验失败/)
    assert.deepEqual(await readdir(cache), [`test-${spec.sha256.slice(0, 12)}`])
  } finally {
    await new Promise(resolve => server.close(resolve))
    await rm(cache, { recursive: true, force: true })
  }
})
