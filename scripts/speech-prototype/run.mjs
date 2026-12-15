import { arch, cpus, homedir, platform, release } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { ensureModel, models, openModel } from './models.mjs'
import { score } from './scoring.mjs'

const defaultCache = join(homedir(), '.cache', 'zerror-speech-prototype')
const groups = ['zh', 'ja', 'mixed']

function positiveInteger(text, maximum, name) {
  if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > maximum) {
    throw new Error(`${name} 必须是 1 至 ${maximum} 的整数`)
  }
  return Number(text)
}

async function readWave(path) {
  const { readWave: read } = (await import('sherpa-onnx-node')).default
  const wave = read(path)
  if (wave?.sampleRate !== 16000 || !wave.samples?.length) {
    throw new Error(`需要非空的 16 kHz 单声道 PCM WAV 文件：${path}`)
  }
  return wave
}

function summarize(group, clips) {
  const totals = clips.reduce((sum, clip) => ({
    edits: sum.edits + clip.edits,
    referenceUnits: sum.referenceUnits + clip.referenceUnits,
    audioSeconds: sum.audioSeconds + clip.audioSeconds,
    inferenceMs: sum.inferenceMs + clip.inferenceMs,
  }), { edits: 0, referenceUnits: 0, audioSeconds: 0, inferenceMs: 0 })
  const times = clips.map(clip => clip.inferenceMs).sort((left, right) => left - right)
  return {
    group,
    metric: group === 'mixed' ? 'MER' : 'CER',
    clips: clips.length,
    ...totals,
    errorRate: totals.edits / totals.referenceUnits,
    medianMs: (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2,
    realTimeFactor: totals.inferenceMs / (1000 * totals.audioSeconds),
  }
}

async function benchmark(manifest, names, config) {
  const entries = JSON.parse(await readFile(manifest, 'utf8'))
  if (!Array.isArray(entries) || !entries.length) throw new Error('样本清单为空')
  const clips = []
  for (const entry of entries) {
    if (!groups.includes(entry.group) || typeof entry.file !== 'string' ||
        typeof entry.text !== 'string' || !score(entry.text, '', entry.group).referenceUnits) {
      throw new Error('样本需要 group、file 和有效的 text')
    }
    const wave = await readWave(resolve(dirname(manifest), entry.file))
    clips.push({ ...entry, wave, audioSeconds: wave.samples.length / wave.sampleRate })
  }

  const results = []
  for (const name of names) {
    const directory = await ensureModel(name, config.cache, config)
    console.error(`运行 ${name}（${clips.length} 条录音）`)
    const loadStart = performance.now()
    const engine = await openModel(name, directory, config)
    const loadMs = performance.now() - loadStart
    const recognized = []
    try {
      await engine.transcribe(clips[0].wave)
      for (const { wave, ...clip } of clips) {
        const start = performance.now()
        const text = await engine.transcribe(wave)
        const inferenceMs = performance.now() - start
        recognized.push({ ...clip, recognized: text, inferenceMs, ...score(clip.text, text, clip.group) })
      }
    } finally {
      await engine.close()
    }
    const summary = groups
      .map(group => [group, recognized.filter(clip => clip.group === group)])
      .filter(([, samples]) => samples.length)
      .map(([group, samples]) => summarize(group, samples))
    results.push({ model: name, bytes: models[name].bytes, loadMs, summary, clips: recognized })
  }
  return { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model,
    language: config.language, threads: config.threads, results }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: 'string', multiple: true },
      language: { type: 'string', default: 'auto' },
      threads: { type: 'string', default: '4' },
      cache: { type: 'string', default: defaultCache },
      offline: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, input, ...extra] = positionals
  if (values.help || !command) {
    console.log('用法：node run.mjs transcribe <wav> | benchmark <manifest.json> | prepare\n' +
      '选项：--model whisper-base|whisper-small|sensevoice（可重复） --language auto|zh|ja|en\n' +
      '      --cache <目录> --threads <数量> --offline')
    return
  }
  if (extra.length || !['prepare', 'benchmark', 'transcribe'].includes(command) ||
      (command === 'prepare' ? input : !input)) throw new Error('命令参数有误，请查看 --help')
  const names = [...new Set(values.model ?? (command === 'benchmark' ? ['whisper-base', 'sensevoice'] : ['whisper-base']))]
  if (names.some(name => !Object.hasOwn(models, name))) throw new Error('模型名称有误，请查看 --help')
  if (!['auto', 'zh', 'ja', 'en'].includes(values.language)) throw new Error('语言应为 auto、zh、ja 或 en')
  const config = { language: values.language, threads: positiveInteger(values.threads, 32, 'threads'),
    cache: resolve(values.cache), offline: values.offline }
  if (command === 'prepare') {
    for (const name of names) console.log(await ensureModel(name, config.cache, config))
  } else if (command === 'benchmark') {
    console.log(JSON.stringify(await benchmark(resolve(input), names, config), null, 2))
  } else {
    if (names.length !== 1) throw new Error('单文件转写请选择一个模型')
    const [name] = names
    const wave = await readWave(resolve(input))
    const engine = await openModel(name, await ensureModel(name, config.cache, config), config)
    try {
      console.log(await engine.transcribe(wave))
    } finally {
      await engine.close()
    }
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
