import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { runtimeFixture } from './fixtures/websiteRuntime'
import { downloadChaoxingRepository, downloadWebsiteRepository, discoverWebsiteRepositories } from '../../src/services/agent/websiteRepositoryGitHub'
import type { WebsiteSnapshot } from '../../src/services/agent/websiteRepositoryCore'

const downloadFork = (previous: WebsiteSnapshot, request: typeof fetch, now = Date.now()) =>
  downloadWebsiteRepository({ owner: 'owner', name: 'repo', root: 'skills/chaoxing', branch: 'main', url: 'https://github.com/owner/repo' }, previous, request, website, now)

const files = { 'SKILL.md': '---\nname: chaoxing\ndescription: Website operations\n---\n# 学习通\n',
  'site-graph.json': JSON.stringify({ id: 'chaoxing', host: 'chaoxing.com', hostPattern: 'chaoxing\\.com', nodes: [], edges: [] }) }
const fallback: WebsiteSnapshot = { revision: 'bundled:1', checkedAt: 0, files }
const website = { version: 1, id: 'chaoxing', name: '学习通', host: 'chaoxing.com', icon: 'assets/icon.png' }
const icon = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZksAAAAASUVORK5CYII=', 'base64')
const sha = (text: string | Buffer) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex')
const fixture = (extra: Record<string, string> = {}) => {
  const pack: Record<string, string | Buffer> = { ...files, 'website.json': JSON.stringify(website), 'assets/icon.png': icon, ...extra }
  const entries = Object.entries(pack).map(([path, text]) => ({ path: `skills/chaoxing/${path}`, mode: '100644', type: 'blob', sha: sha(text), size: Buffer.byteLength(text) }))
  const request = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    expect(init?.method).toBe('GET')
    expect((init?.headers as any).Authorization).toBeUndefined()
    if (url.endsWith('/commits/main') || url.endsWith('/commits/release') || url.endsWith('/commits/dev')) return Response.json({ sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } }, { headers: { etag: '"etag"' } })
    if (url.includes('/git/trees/')) return Response.json({ tree: entries, truncated: false })
    if (!url.includes('/git/blobs/')) return Response.json({ default_branch: 'main' })
    const text = Object.values(pack).find(text => url.endsWith(sha(text)))!
    return Response.json({ sha: sha(text), size: Buffer.byteLength(text), encoding: 'base64', content: Buffer.from(text).toString('base64') })
  })
  return { request, entries }
}

describe('GitHub website snapshot downloads', () => {
  it('accepts an integrity-checked compiled runtime from the same commit without exposing it as experience text', async () => {
    const runtime = runtimeFixture()
    const { request } = fixture({ 'runtime.json': JSON.stringify(runtime) })
    const result = await downloadFork(fallback, request as typeof fetch, 1000)
    expect(result.runtime).toEqual(runtime)
    expect(result.tools?.[0].function.name).toBe('browser_site_chaoxing__read_catalog')
    expect(result.files['runtime.json']).toBeUndefined()
    runtime.bundle.code += 'changed'
    const corrupt = fixture({ 'runtime.json': JSON.stringify(runtime) })
    await expect(downloadFork(fallback, corrupt.request as typeof fetch)).rejects.toThrow('哈希')
  })
  it('downloads a public snapshot pinned to one commit, verifying actual blob bytes', async () => {
    const { request } = fixture()
    const result = await downloadFork(fallback, request as typeof fetch, 1000)
    expect(result).toEqual({ revision: 'a'.repeat(40), checkedAt: 1000, etag: '"etag"', files, website, icon: { path: website.icon, dataUrl: `data:image/png;base64,${icon.toString('base64')}` } })
    expect(request.mock.calls[1][0]).toContain(`/git/trees/${'b'.repeat(40)}?recursive=1`)
    expect(request.mock.calls.slice(2).every(([url]) => /\/git\/blobs\/[a-f0-9]{40}$/.test(url))).toBe(true)
  })

  it('uses conditional reads and never downloads unchanged files', async () => {
    const previous = { ...fallback, revision: 'a'.repeat(40), etag: '"etag"' }
    const request = vi.fn(async (_url: string, init: RequestInit) => {
      expect((init.headers as any)['If-None-Match']).toBe('"etag"')
      return new Response(null, { status: 304 })
    })
    expect(await downloadFork(previous, request as typeof fetch, 2000)).toEqual({ ...previous, checkedAt: 2000 })
    expect(request).toHaveBeenCalledOnce()
  })
  it('discovers a website and previews the icon from the same pinned repository tree', async () => {
    const { request } = fixture()
    expect(await discoverWebsiteRepositories('https://github.com/owner/repo', request as typeof fetch)).toEqual([{
      source: { owner: 'owner', name: 'repo', branch: 'main', root: 'skills/chaoxing', url: 'https://github.com/owner/repo' },
      website, icon: { path: website.icon, dataUrl: `data:image/png;base64,${icon.toString('base64')}` }, revision: 'a'.repeat(40),
    }])
  })
  it.each([
    ['Miaozeqiu/ZError-chaoxing/tree/dev/skills/chaoxing', 'dev'],
    ['another/ZError-chaoxing', 'main'],
    ['Miaozeqiu/unrelated', 'main'],
  ])('uses a published package only for known sources %s', async (url, branch) => {
    const { request } = fixture()
    const [entry] = await discoverWebsiteRepositories(url, request as typeof fetch)
    expect(entry.source.branch).toBe(branch)
    expect(request.mock.calls.some(([url]) => url.endsWith('/commits/' + branch))).toBe(true)
  })
  it('rejects packages without an in-repository icon before importing any files', async () => {
    const { request, entries } = fixture()
    entries.splice(entries.findIndex(entry => entry.path.endsWith('/assets/icon.png')), 1)
    await expect(discoverWebsiteRepositories('owner/repo', request as typeof fetch)).rejects.toThrow('不支持')
    await expect(downloadFork(fallback, request as typeof fetch)).rejects.toThrow('不支持')
  })

  it('rejects truncated trees, unsafe paths and symlinks without accepting a partial cache', async () => {
    for (const entry of [{ path: 'skills/chaoxing/../../SKILL.md' }, { mode: '120000' }, { path: 'skills/chaoxing/scripts/run.js' }]) {
      const { request, entries } = fixture()
      Object.assign(entries[0], entry)
      await expect(downloadFork(fallback, request as typeof fetch)).rejects.toThrow('不支持')
    }
    const { request } = fixture()
    const original = request.getMockImplementation()!
    request.mockImplementation((url, init) => url.includes('/git/trees/') ? Promise.resolve(Response.json({ tree: [], truncated: true })) : original(url, init))
    await expect(downloadFork(fallback, request as typeof fetch)).rejects.toThrow('不完整')
  })

  it('rejects altered content even when the remote supplies a valid-looking SHA and length', async () => {
    const { request } = fixture(); const original = request.getMockImplementation()!
    request.mockImplementation(async (url, init) => {
      const response = await original(url, init)
      if (!url.includes('/git/blobs/')) return response
      const body = await response.json()
      body.content = Buffer.from('x'.repeat(body.size)).toString('base64')
      return Response.json(body)
    })
    await expect(downloadFork(fallback, request as typeof fetch)).rejects.toThrow('校验失败')
  })

  it('honors rate-limit retry times, returning no replacement snapshot', async () => {
    const request = vi.fn(async () => new Response('', { status: 429, headers: { 'retry-after': '120' } }))
    await expect(downloadFork(fallback, request as typeof fetch, 1000)).rejects.toMatchObject({ retryAt: 121000 })
    expect(request).toHaveBeenCalledOnce()
  })
})

const release = () => {
  const revision = 'f'.repeat(40)
  const data = JSON.stringify({ revision, website, files, runtime: runtimeFixture(),
    icon: { path: website.icon, dataUrl: 'data:image/png;base64,' + icon.toString('base64') } })
  const asset = { name: 'experience.json', state: 'uploaded', id: 101, size: Buffer.byteLength(data),
    digest: 'sha256:' + createHash('sha256').update(data).digest('hex') }
  const meta = { draft: false, prerelease: false, tag_name: 'v1.2.0', target_commitish: revision, assets: [asset] }
  const request = vi.fn(async (url: string) => {
    if (url.endsWith('/releases/latest')) return Response.json(meta, { headers: { etag: '"release"' } })
    if (url.endsWith('/releases/assets/101')) return new Response(data)
    throw Error('unexpected URL ' + url)
  })
  return { revision, data, meta, asset, request }
}

describe('official GitHub Releases', () => {
  it('uses a verified snapshot for discovery and detects changes before installation', async () => {
    const { request, revision, meta } = release()
    const [candidate] = await discoverWebsiteRepositories('miaozeqiu/ZError-chaoxing', request as typeof fetch)
    expect(candidate.source).toMatchObject({ distribution: 'github-releases', root: 'skills/chaoxing' })
    expect(candidate.revision).toBe(revision)
    expect(request.mock.calls).toHaveLength(2)
    meta.target_commitish = 'a'.repeat(40)
    await expect(downloadWebsiteRepository(candidate.source, fallback, request as typeof fetch, website, 0, revision)).rejects.toThrow('重新预览')
  })
  it('verifies release identity, integrity, redirects and stable status', async () => {
    for (const mode of ['revision','digest','redirect','draft','missing','duplicate']) {
      const { meta, asset, request } = release()
      if (mode === 'revision') meta.target_commitish = 'a'.repeat(40)
      if (mode === 'digest') asset.digest = 'sha256:' + '0'.repeat(64)
      if (mode === 'draft') meta.draft = true
      if (mode === 'missing') meta.assets = []
      if (mode === 'duplicate') meta.assets.push(asset)
      if (mode === 'redirect') request.mockResolvedValueOnce(Response.json(meta)).mockResolvedValueOnce(Response.redirect('https://external.example/', 302))
      await expect(downloadChaoxingRepository(fallback, request as typeof fetch)).rejects.toThrow()
    }
  })
  it('uses the pinned asset digest and tag even when the API is rate limited', async () => {
    const { revision, data, meta } = release()
    const request = vi.fn(async (url: string) => {
      if (url.endsWith('/releases/latest')) return new Response('', { status: 429 })
      if (url.endsWith('/latest/download/release.json')) return Response.json({ revision, tag: meta.tag_name, assets: meta.assets })
      expect(url).toBe('https://github.com/Miaozeqiu/ZError-chaoxing/releases/download/v1.2.0/experience.json')
      return new Response(data)
    })
    const result = await downloadChaoxingRepository(fallback, request as typeof fetch)
    expect(result.runtime).toEqual(runtimeFixture())
    expect(result.revision).toBe(revision)
  })
})
