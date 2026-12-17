import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const whisperRevision = '5359861c739e955e79d9a303bcbc70fb988958b1'
const senseVoiceArchive = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17'

export const models = {
  'whisper-base': {
    file: 'ggml-base-q5_1.bin',
    url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${whisperRevision}/ggml-base-q5_1.bin`,
    bytes: 59707625,
    sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898',
  },
  'whisper-small': {
    file: 'ggml-small-q5_1.bin',
    url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${whisperRevision}/ggml-small-q5_1.bin`,
    bytes: 190085487,
    sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
  },
  sensevoice: {
    file: 'model.int8.onnx',
    archive: `${senseVoiceArchive}.tar.bz2`,
    url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${senseVoiceArchive}.tar.bz2`,
    bytes: 163002883,
    sha256: '7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e',
  },
}

async function isModelReady(directory, spec) {
  try {
    const model = await stat(join(directory, spec.file))
    if (!model.isFile() || model.size === 0) return false
    if (!spec.archive) return model.size === spec.bytes
    return (await stat(join(directory, 'tokens.txt'))).isFile()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return false
  }
}

export async function ensureModel(name, cache, { offline = false, spec = models[name] } = {}) {
  if (!spec) throw new Error(`未知模型 ${name}`)
  const cacheName = `${name}-${spec.sha256.slice(0, 12)}`
  const target = join(cache, cacheName)
  if (await isModelReady(target, spec)) return target
  if (offline) throw new Error(`${name} 还未下载`)

  await mkdir(cache, { recursive: true })
  const stage = await mkdtemp(join(cache, `.${name}-`))
  try {
    console.error(`下载 ${name}（${(spec.bytes / 1048576).toFixed(1)} MiB）`)
    const source = join(stage, spec.archive ?? spec.file)
    const response = await fetch(spec.url, { signal: AbortSignal.timeout(10 * 60_000) })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error(`${name} 下载失败（HTTP ${response.status}）`)
    }
    let bytes = 0
    const hash = createHash('sha256')
    const verify = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length
        if (bytes > spec.bytes) return callback(new Error(`${name} 下载体积超过清单`))
        hash.update(chunk)
        callback(null, chunk)
      },
    })
    await pipeline(response.body, verify, createWriteStream(source, { flags: 'wx' }))
    if (bytes !== spec.bytes || hash.digest('hex') !== spec.sha256) {
      throw new Error(`${name} 下载文件校验失败`)
    }

    let ready = stage
    if (spec.archive) {
      ready = join(stage, 'model')
      await mkdir(ready)
      const prefix = spec.archive.replace(/\.tar\.bz2$/, '')
      await exec('tar', ['-xf', source, '-C', ready, '--strip-components=1',
        `${prefix}/${spec.file}`, `${prefix}/tokens.txt`])
    }
    if (!await isModelReady(ready, spec)) throw new Error(`${name} 缺少模型文件`)
    try {
      await rename(ready, target)
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code) ||
          !await isModelReady(target, spec)) throw error
    }
    return target
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function openModel(name, directory, { language, threads }) {
  const modelPath = join(directory, models[name].file)
  if (name === 'sensevoice') {
    const { OfflineRecognizer } = (await import('sherpa-onnx-node')).default
    const recognizer = await OfflineRecognizer.createAsync({
      modelConfig: {
        senseVoice: { model: modelPath, language, useInverseTextNormalization: 0 },
        tokens: join(directory, 'tokens.txt'),
        provider: 'cpu',
        numThreads: threads,
      },
      decodingMethod: 'greedy_search',
    })
    return {
      async transcribe(wave) {
        const stream = recognizer.createStream()
        stream.acceptWaveform(wave)
        const result = await recognizer.decodeAsync(stream)
        return result.text.trim()
      },
      async close() {},
    }
  }

  const { initWhisper } = await import('@fugood/whisper.node')
  const context = await initWhisper({ filePath: modelPath, useGpu: false })
  return {
    async transcribe(wave) {
      const { result, isAborted } = await context.transcribeData(wave.samples, {
        language,
        maxThreads: threads,
        temperature: 0,
        translate: false,
      }).promise
      if (isAborted) throw new Error('语音转写已中止')
      return result.trim()
    },
    close: () => context.release(),
  }
}
