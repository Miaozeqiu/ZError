import type { AgentChatMessage } from '../chatTypes'
import { isWebsiteRuntimeToolName, type InstalledWebsiteTool } from './protocol'

export type WebsiteToolLookup = (name: string) => InstalledWebsiteTool | undefined

// Rank only the first set of schemas. This is not a permissions check. The
// registry still exposes every name, validates arguments and enforces effects.
const deferredCommands = new Set(['credentials.fill', 'document.edit', 'browser.fill',
  'media.play', 'media.mute', 'model.generate', 'service.request', 'workflow.checkpoint'])

function isEntry({ tool }: InstalledWebsiteTool) {
  const { commands, parameters } = tool
  const required = Array.isArray(parameters.required) ? parameters.required : []
  if (required.includes('confirm')) return false
  if (commands.includes('credentials.request')) return true
  const properties = parameters.properties as Record<string, { type?: unknown }> | undefined
  if (properties?.read_only?.type === 'boolean') return true
  if (commands.some(op => deferredCommands.has(op))) return false
  // Some detail views also allow an optional edit. A required payload or a
  // fill-only tool, on the other hand, needs a concrete target first.
  return !commands.includes('document.fill') || (!required.length && commands.includes('document.query'))
}

export function initialWebsiteTools(names: string[], active?: AgentChatMessage, resolve?: WebsiteToolLookup): string[] {
  if (!resolve || names.length < 9 || active?.run?.recoveredFrom || active?.awaitingVideo
    || active?.run?.usage?.rejectedTools || active?.run?.operations?.some(op => op.state === 'pending' || op.state === 'uncertain')
    || active?.steps?.some(step => step.status === 'failed' || step.name === 'install_website_repository'
      || step.name === 'browser_workflows' || isWebsiteRuntimeToolName(step.name))) return names

  const site = resolve(names[0])
  if (!site || site.runtime.tools.length !== names.length) return names
  const selected: string[] = []
  let hasEntry = false
  for (const name of names) {
    const entry = resolve(name)
    if (!entry || entry.authority !== site.authority || entry.siteId !== site.siteId || entry.revision !== site.revision
      || entry.runtime.bundle.sha256 !== site.runtime.bundle.sha256) return names
    if (!isEntry(entry)) continue
    selected.push(name)
    if (!entry.tool.commands.includes('credentials.request')) hasEntry = true
  }
  return hasEntry && names.length - selected.length >= 3 ? selected : names
}
