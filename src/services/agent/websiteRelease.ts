import { validateWebsiteRuntime, verifyWebsiteRuntime } from './websiteRuntime/protocol'
import { validateWebsiteTools } from './websiteToolDefinitions'
import { validateWebsiteSnapshot, type WebsiteSnapshot } from './websiteRepositoryCore'
import { repositoryIcon, websiteManifest, type GitHubWebsiteSource } from './websiteRepositoryManifest'

const origins = new Set(['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com',
  'https://github-releases.githubusercontent.com'])
const throttled = (r: Response) => r.status === 429 || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0')
const tagPattern = /^v\d+\.\d+\.\d+$/
const assetName = /^(?:[a-z0-9-]+\.)?experience\.json$/
type Asset = { name: string; id?: number; size: number; digest: string; state?: string }

async function bytes(response: Response, limit: number) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Error('无法下载网站发布包或文件过大（HTTP ' + response.status + '）')
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if ((size += value.length) > limit) throw new Error('网站发布包超过大小限制')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const result = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length }
  return result
}
const parse = (b: Uint8Array) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b))

// Use only the canonical repository and GitHub's HTTPS asset hosts. Never trust a URL from package JSON.
export async function readWebsiteRelease(source: GitHubWebsiteSource, request: typeof fetch, now: number,
  requireRuntime: boolean, previous?: WebsiteSnapshot, pinned?: string) {
  const api = 'https://api.github.com/repos/' + source.owner + '/' + source.name
  const web = 'https://github.com/' + source.owner + '/' + source.name + '/releases/'
  const signal = AbortSignal.timeout(45000)
  const get = (url: string, headers: Record<string, string>) => {
    const init: RequestInit & { maxRedirections: number } = {
      method: 'GET', headers, credentials: 'omit', redirect: 'manual', maxRedirections: 0, signal,
    }
    return request(url, init)
  }
  async function assetBytes(url: string, limit: number, backup?: string) {
    for (let i = 0; i < 5; i++) {
      const res = await get(url, { Accept: 'application/octet-stream' })
      if (backup && throttled(res)) {
        await res.body?.cancel()
        url = backup
        backup = undefined
        continue
      }
      if (![301, 302, 303, 307, 308].includes(res.status)) return bytes(res, limit)
      await res.body?.cancel()
      const next = new URL(res.headers.get('location') || '', url)
      const prefix = web + 'download/'
      if (next.username || next.password || !(origins.has(next.origin) || (next.href.startsWith(prefix)
        && /^v\d+\.\d+\.\d+\/release\.json$/.test(next.href.slice(prefix.length))))) throw new Error('网站发布包的跳转地址无效')
      url = next.href
    }
    throw new Error('网站发布包重定向次数过多')
  }
  const head = await get(api + '/releases/latest', { Accept: 'application/vnd.github+json',
    ...(previous?.etag ? { 'If-None-Match': previous.etag } : {}) })
  if (head.status === 304 && previous?.website && previous.icon) return [{ ...previous, checkedAt: now }]
  const direct = throttled(head)
  if (direct) await head.body?.cancel()
  const index = parse(direct ? await assetBytes(web + 'latest/download/release.json', 65536) : await bytes(head, 512 * 1024))
  const revision = direct ? index.revision : index.target_commitish
  const tag = direct ? index.tag : index.tag_name
  if (!/^[a-f0-9]{40}$/.test(revision) || !tagPattern.test(tag) || !Array.isArray(index.assets)
    || (!direct && (index.draft !== false || index.prerelease !== false))) throw new Error('网站正式发布信息无效')
  if (pinned && pinned !== revision) throw new Error('网站发布版本已变化，请重新预览后导入')
  const etag = direct ? undefined : head.headers.get('etag') ?? undefined
  const primary = source.name.slice('ZError-'.length).toLowerCase()
  const names = primary === 'uai' ? ['experience.json', 'uai-learning.experience.json'] : ['experience.json']
  const packages: WebsiteSnapshot[] = []
  for (const name of names) {
    const id = name === 'experience.json' ? primary : name.split('.')[0]
    if (source.root && source.root !== 'skills/' + id) continue
    const matches = index.assets.filter((a: Asset) => a.name === name)
    const asset: Asset = matches[0]
    if (matches.length !== 1 || !assetName.test(asset.name) || !Number.isSafeInteger(asset.size) || asset.size <= 0
      || asset.size > 6 * 1024 * 1024 || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)
      || (!direct && (asset.state !== 'uploaded' || !Number.isSafeInteger(asset.id) || asset.id! <= 0))) throw new Error('网站发布附件信息无效')
    const href = web + 'download/' + tag + '/' + name
    const data = await assetBytes(direct ? href : api + '/releases/assets/' + asset.id, asset.size, direct ? undefined : href)
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(b => b.toString(16).padStart(2, '0')).join('')
    if (data.length !== asset.size || 'sha256:' + digest !== asset.digest) throw new Error('网站发布附件校验失败')
    const payload = parse(data), website = websiteManifest(payload.website)
    if (payload.revision !== revision || website.id !== id || payload.icon?.path !== website.icon
      || typeof payload.icon.dataUrl !== 'string' || payload.icon.dataUrl.length > 360000) throw new Error('网站发布包身份或版本不符')
    const icon = repositoryIcon(website.icon, Uint8Array.from(atob(payload.icon.dataUrl.split(',')[1]), c => c.charCodeAt(0)))
    if (icon.dataUrl !== payload.icon.dataUrl) throw new Error('网站图标类型不符')
    const runtime = payload.runtime === undefined ? undefined : validateWebsiteRuntime(payload.runtime, website.id)
    if (!runtime && requireRuntime) throw new Error('网站发布包缺少运行包')
    if (runtime) await verifyWebsiteRuntime(runtime)
    const snapshot = { website, icon, revision, etag, checkedAt: now, files: payload.files,
      ...(runtime ? { runtime, tools: validateWebsiteTools(website.host, undefined, runtime, website.id) } : {}) }
    validateWebsiteSnapshot(snapshot, website)
    packages.push(snapshot)
  }
  if (!packages.length || new Set(packages.map(p => p.website!.host)).size !== packages.length) throw new Error('网站发布目录无效')
  return packages
}
