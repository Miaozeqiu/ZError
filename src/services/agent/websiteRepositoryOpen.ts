import { validateWebsiteRuntime, verifyWebsiteRuntime } from './websiteRuntime/protocol'
import { validateWebsiteTools } from './websiteToolDefinitions'
import { ZERROR_OPEN_ORIGIN } from '../app/openApi'
import { validateWebsiteSnapshot, type WebsiteSnapshot } from './websiteRepositoryCore'
import { limitedJson, publishedWebsite, WebsiteRepositoryHttpError } from './websiteRepositoryGitHub'
import { parseGitHubWebsiteUrl, websiteManifest, websiteManifestIdentity, type GitHubWebsiteSource } from './websiteRepositoryManifest'
import { websiteHostAwait } from './websiteRuntime/abortable'

const commitSha = /^[a-f0-9]{40}$/

export function customWebsiteExperienceUrl(input: string): string {
  if (!/^https?:\/\//i.test(input.trim())) throw new Error('请输入完整的 HTTP 或 HTTPS 地址。')
  let url: URL
  try { url = new URL(input.trim()) } catch { throw new Error('请输入完整的 HTTP 或 HTTPS 地址。') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('请输入 HTTP 或 HTTPS 地址，地址中不能包含账号密码或锚点。')
  }
  return url.href
}

export async function downloadCustomWebsiteExperience(
  url: string,
  identity: { id?: string; host: string },
  request: typeof fetch,
): Promise<WebsiteSnapshot> {
  return fetchWebsiteExperience(customWebsiteExperienceUrl(url), identity, request)
}

type OpenCatalogEntry = ReturnType<typeof websiteManifestIdentity> & { source: GitHubWebsiteSource }
const catalogUrl = ZERROR_OPEN_ORIGIN + '/v1/website-experience'
let catalog = new Map<string, OpenCatalogEntry>()
let catalogExpires = 0
let loadingCatalog: Promise<void> | undefined
let catalogError: unknown

async function loadOpenCatalog(request: typeof fetch, strict: boolean, refresh = false) {
  if (refresh || Date.now() >= catalogExpires || (strict && catalogError)) {
    loadingCatalog ??= (async () => {
      const response = await request(catalogUrl, {
        headers: { Accept: 'application/json' }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12000),
      })
      if (!response.ok) throw new Error(`Open 目录读取失败（HTTP ${response.status}）`)
      const data = await limitedJson(response, 512 * 1024)
      if (!Array.isArray(data?.sites)) throw new Error('Open 目录缺少 sites')
      const next = new Map<string, OpenCatalogEntry>()
      for (const row of data.sites) {
        const site = websiteManifestIdentity(row)
        const { owner, name, url } = parseGitHubWebsiteUrl(row.url)
        if (next.has(site.host) || typeof row.branch !== 'string' || !row.branch ||
          typeof row.root !== 'string' || (row.root && !/^(?:skills|\.agents\/skills)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.root))) throw new Error('Open 目录条目无效')
        const source = { owner, name, url, branch: row.branch, root: row.root }
        next.set(site.host, { ...site, source: { ...(publishedWebsite(source) || source), root: row.root } })
      }
      catalog = next
      catalogError = undefined
      catalogExpires = Date.now() + 300_000
    })().catch(error => { catalogError = error; catalogExpires = Date.now() + 30_000 }).finally(() => { loadingCatalog = undefined })
    await loadingCatalog
  }
  if (strict && catalogError) throw catalogError
  return catalog
}

export async function listOpenWebsites(request: typeof fetch, refresh = false) {
  const entries = await loadOpenCatalog(request, true, refresh)
  return Array.from(entries.values(), ({ id, name, host, source }) => ({ id, name, host, url: source.url }))
}

export async function findOpenWebsite(host: string, request: typeof fetch, strict = false) {
  const entries = await loadOpenCatalog(request, strict)
  // Match locally, most specific domain first. Never send the visited URL to Open.
  for (let suffix = host; suffix.includes('.'); suffix = suffix.slice(suffix.indexOf('.') + 1)) {
    const match = entries.get(suffix)
    if (match) return match
  }
  return undefined
}

export const openWebsiteExperienceUrl = (host: string) => catalogUrl + '/' + encodeURIComponent(host)

export async function downloadOpenWebsiteExperience(
  identity: { id: string; host: string },
  previous: WebsiteSnapshot,
  request: typeof fetch,
  signal?: AbortSignal,
): Promise<WebsiteSnapshot> {
  return fetchWebsiteExperience(openWebsiteExperienceUrl(identity.host), identity, request, previous, previous.website ? 16000 : 45000, signal)
}

async function fetchWebsiteExperience(
  endpoint: string,
  identity: { id?: string; host: string },
  request: typeof fetch,
  previous?: WebsiteSnapshot,
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<WebsiteSnapshot> {
  signal?.throwIfAborted()
  const revision = previous?.website && previous.icon
    && commitSha.test(previous.revision) ? previous.revision : ''
  const url = new URL(endpoint)
  if (revision) url.searchParams.set('revision', revision)
  const headers = previous ? { Accept: 'application/json' } : { Accept: 'application/json', 'Cache-Control': 'no-cache' }
  const timeout = AbortSignal.timeout(timeoutMs ?? (previous ? 16000 : 8000))
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const init: RequestInit & { maxRedirections: number } = {
    headers,
    signal: requestSignal,
    redirect: 'error',
    maxRedirections: 0,
    credentials: 'omit',
  }
  const response = await websiteHostAwait(requestSignal, async () => {
    const response = await request(url.href, init)
    if (requestSignal.aborted) {
      // 兼容原生网络层迟到的回执，取消后不留下未消费的响应流。
      void response.body?.cancel().catch(() => undefined)
      requestSignal.throwIfAborted()
    }
    return response
  }).catch((error: unknown) => {
    signal?.throwIfAborted()
    if (previous) throw error
    throw new Error('无法连接自定义网站经验接口，请检查地址和服务状态。')
  })

  if (!response.ok) {
    const retry = Number(response.headers.get('retry-after'))
    throw new WebsiteRepositoryHttpError(
      `网站经验更新失败（HTTP ${response.status}），已保留本地内容`,
      Date.now() + (Number.isFinite(retry) && retry > 0 ? retry : previous ? 60 : 10) * 1000,
    )
  }

  const data = await websiteHostAwait(requestSignal, () => limitedJson(response, 13 * 1024 * 1024, requestSignal)).catch((error: unknown) => {
    if (!previous && error instanceof SyntaxError) throw new Error('自定义地址应返回网站经验 JSON。')
    throw error
  })
  if (revision && data?.unchanged === true && data.revision === revision) {
    return { ...previous, checkedAt: Date.now() }
  }
  if (!data?.website || !data.icon || (previous && (typeof data.revision !== 'string' || !commitSha.test(data.revision)))) {
    throw new Error('网站经验快照不完整，已保留本地内容')
  }
  const website = websiteManifest(data.website)
  if (website.host !== identity.host || (identity.id && website.id !== identity.id)) {
    throw new Error('响应中的网站标识或域名与当前网站不一致。')
  }
  const runtime = data.runtime === undefined ? undefined : validateWebsiteRuntime(data.runtime, website.id)
  if (runtime) await verifyWebsiteRuntime(runtime)
  requestSignal.throwIfAborted()
  const snapshot: WebsiteSnapshot = {
    revision: typeof data.revision === 'string' && data.revision.trim() && data.revision.length <= 128 ? data.revision : 'custom-http',
    files: data.files,
    website,
    icon: data.icon,
    checkedAt: Date.now(),
    ...(runtime ? { runtime } : {}),
    ...(data.tools !== undefined || runtime ? { tools: validateWebsiteTools(website.host, data.tools, runtime, website.id) } : {}),
    ...(typeof data.scriptManifest === 'string' && data.scriptManifest.length <= 2048 ? { scriptManifest: data.scriptManifest } : {}),
  }
  validateWebsiteSnapshot(snapshot, website)
  return snapshot
}
