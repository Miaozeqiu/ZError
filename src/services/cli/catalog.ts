import { assembleAgentTools, availableAgentTools } from '../agent/tools'
import type { ToolDefinition } from '../agent/core/tools'
import { WEBSITE_HOST_TOOLS } from '../agent/websiteRuntime/hostTools'
import { experienceHostForPage, ensureWebsiteRepository, hasWebsiteRepository, websiteToolsForHost } from '../agent/websiteRepository'
import { settingsManager } from '../app/settings'
import { REGISTER_CREDENTIALS } from '../security/credentialCall'

export async function cliToolCatalog(url = ''): Promise<ToolDefinition[]> {
  const { modelConfigManager } = await import('../model/configManager')
  await Promise.all([settingsManager.ready, modelConfigManager.ready])
  const host = url ? await experienceHostForPage(url).catch(() => '') : ''
  if (host && hasWebsiteRepository(host)) await ensureWebsiteRepository(host)
  const tools = availableAgentTools([...assembleAgentTools(url, undefined, modelConfigManager.getSettings()), ...websiteToolsForHost(host), ...WEBSITE_HOST_TOOLS], settingsManager.get('search')) as ToolDefinition[]
  return [...new Map(tools.map(tool => [tool.function.name, tool])).values()]
    .filter(tool => tool.function.name !== REGISTER_CREDENTIALS)
}
