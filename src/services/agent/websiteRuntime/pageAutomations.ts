import { clearWebsiteObservation } from './observations'
import { watch } from 'vue'
import { listenBrowserLoad } from '../../browser/appBrowser'
import { websiteRepositoryHosts, installedExperienceHost, ensureWebsiteRepository, websitePageAutomationTools, onWebsiteRepositoryChanged } from '../websiteRepository'
import { executeInstalledWebsiteTool } from './installedTool'
import { executeWebsiteHostTool } from './hostTools'
import { createWebsiteAutomationScheduler, type AutomaticPage } from './automationScheduler'
import type { ChatToolContext } from '../toolContext'

const sourceHost = (url: string) => {
  try { return installedExperienceHost(new URL(url).hostname) }
  catch { return '' }
}
const samePage = (a: AutomaticPage, b: AutomaticPage) =>
  a.browserId === b.browserId && a.sessionId === b.sessionId && a.url === b.url

export async function startWebsitePageAutomations(pages: () => AutomaticPage[]) {
  // 每个标签独立记录已观察的版本，包括“页面已就绪，但尚未安装仓库”。
  const versions = new Map<string, { host: string; version: string }>()
  const loading = new Set<string>()
  const clear = (id: string) => {
    versions.delete(id)
    clearWebsiteObservation(id)
  }
  const scheduler = createWebsiteAutomationScheduler({
    resolve: async (page, signal) => {
      await websiteRepositoryHosts()
      signal.throwIfAborted()
      const host = sourceHost(page.url)
      if (host) await ensureWebsiteRepository(host)
      signal.throwIfAborted()
      // 读取过程中若匹配来源切换，交给调度器重新解析，不能在旧来源上启动。
      if (sourceHost(page.url) !== host) throw new Error('页面关联的网站仓库已更换')
      const tools = host ? websitePageAutomationTools(host) : []
      versions.set(page.browserId, { host, version: JSON.stringify(tools) })
      return tools.map(tool => tool.name)
    },
    run: async (page, name, abort, args) => {
      const ctx = { sessionId: page.sessionId, assistantId: '', abort, role: 'execute',
        browserId: () => pages().some(current => samePage(current, page)) ? page.browserId : '' } as ChatToolContext
      ctx.invokeHostTool = async (tool, args) => JSON.parse(await executeWebsiteHostTool(tool, args, ctx, page.browserId))
      return JSON.parse(await executeInstalledWebsiteTool(name, args, ctx, page.browserId, { background: true }))
    },
  })
  const reconcile = (current: AutomaticPage[], force = false) =>
    scheduler.reconcile(current.filter(page => !loading.has(page.browserId)), force)
  const stopWatch = watch(pages, (current, previous) => {
    for (const old of previous || []) {
      if (!current.some(row => samePage(row, old))) clear(old.browserId)
      if (!current.some(row => row.browserId === old.browserId)) loading.delete(old.browserId)
    }
    reconcile(current)
  }, { immediate: true, deep: true })
  const reload = () => reconcile(pages(), true)
  const stopSource = onWebsiteRepositoryChanged(host => {
    for (const page of pages()) {
      const before = versions.get(page.browserId)
      // 页面首次调度尚未完成时会自己读取最新工具，无需再次启动。
      if (!before) continue
      const current = sourceHost(page.url)
      if (current !== host && before.host !== host) continue
      const tools = current ? websitePageAutomationTools(current) : []
      if (before.host === current && before.version === JSON.stringify(tools)) continue
      clear(page.browserId)
      scheduler.schedule(page, true)
    }
  })
  window.addEventListener('auth-changed', reload)
  window.addEventListener('online', reload)
  let stopLoad: (() => void) | undefined
  const dispose = () => {
    stopWatch()
    stopSource()
    stopLoad?.()
    window.removeEventListener('auth-changed', reload)
    window.removeEventListener('online', reload)
    scheduler.dispose()
    for (const page of pages()) clearWebsiteObservation(page.browserId)
    versions.clear()
    loading.clear()
  }
  try {
    stopLoad = await listenBrowserLoad(event => {
      clear(event.id)
      const page = pages().find(page => page.browserId === event.id)
      if (event.phase === 'finished') {
        loading.delete(event.id)
        if (page) scheduler.schedule(page, true)
      } else {
        if (page && event.phase === 'started') loading.add(event.id)
        scheduler.cancel(event.id)
      }
    })
  } catch (error) { dispose(); throw error }
  return dispose
}
