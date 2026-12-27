import { invoke } from '@tauri-apps/api/core'

export type BrowserCapabilities = {
  secureFill: boolean
  secureFillInFrames: boolean
  secureLoginFrame?: boolean
  audioMute: boolean
  snapshotViaScript: boolean
  scriptFrameIdentities?: boolean
  renderPending?: boolean
  pageScriptActions: boolean
  cdpInput: boolean
  nativeGtkInput: boolean
  nativeAppKitHover: boolean
}

let cached: BrowserCapabilities | undefined

// The backend decides which operations its current platform and engine implement.
export const browserCapabilities = async (): Promise<BrowserCapabilities> => {
  if (cached) return cached
  const raw = await invoke<Partial<BrowserCapabilities>>('browser_capabilities').catch(() => null)
  const capabilities = {
    secureFill: raw?.secureFill === true,
    secureFillInFrames: raw?.secureFillInFrames === true,
    ...(raw?.secureLoginFrame === true ? { secureLoginFrame: true } : {}),
    audioMute: raw?.audioMute === true,
    snapshotViaScript: raw?.snapshotViaScript === true,
    scriptFrameIdentities: raw?.scriptFrameIdentities === true,
    ...(raw?.renderPending === true ? { renderPending: true } : {}),
    pageScriptActions: raw?.pageScriptActions === true,
    cdpInput: raw?.cdpInput === true,
    nativeGtkInput: raw?.nativeGtkInput === true,
    nativeAppKitHover: raw?.nativeAppKitHover === true,
  }
  if (raw) cached = capabilities
  return capabilities
}
