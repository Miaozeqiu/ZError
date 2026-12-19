import { openUrl } from '@tauri-apps/plugin-opener'

/** Match the opener plugin's app-link behavior without injecting it into browser tabs. */
export function openAppLink(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.altKey) return
  const link = event.composedPath().find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement)
  if (!link?.href || (link.target.toLowerCase() !== '_blank' && !event.ctrlKey && !event.shiftKey)) return
  if (!['http:', 'https:', 'mailto:', 'tel:'].includes(link.protocol)) return
  event.preventDefault()
  void openUrl(link.href).catch(error => console.error('[app link]', error))
}
