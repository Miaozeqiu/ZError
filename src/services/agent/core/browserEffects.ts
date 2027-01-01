import { parseToolObject } from '../toolArgs'
import { isWebsiteRuntimeToolName } from '../websiteRuntime/protocol'
import { isReadOnlyBrowserScript } from './scriptEffect'

type Step = { name?: string; arguments?: string }

const targetActions = new Set([
  'browser_click', 'browser_click_text', 'browser_drag', 'browser_hover', 'browser_press',
  'browser_scroll', 'browser_select_option', 'browser_set_checked', 'browser_type', 'browser_upload',
])
const pageActions = new Set([
  ...targetActions, 'browser_package_act', 'browser_navigate', 'browser_reload', 'browser_go_back',
  'browser_go_forward', 'browser_home_shortcuts', 'browser_open_tab', 'browser_close_tab',
])
const reads = new Set([
  'browser_get_state', 'browser_get_page', 'browser_find', 'browser_screenshot', 'browser_site_graph',
])

export const targetsPageElement = (name: string) => targetActions.has(name) || name === 'browser_speech_input'
export const browserMutation = (name: string) => pageActions.has(name)
export const observationTool = (name: string) => isWebsiteRuntimeToolName(name)
  || name === 'browser_package_read' || name === 'browser_get_page' || name === 'browser_screenshot'

// The persisted history can include older calls, before waits were restricted
// to read-only predicates. Missing eval source cannot prove a passive read.
export function isPassivePageRead(step: Step) {
  if (step.name === 'browser_eval') {
    const script = parseToolObject(step.arguments)?.script
    return typeof script === 'string' && isReadOnlyBrowserScript(script)
  }
  if (step.name === 'browser_wait') {
    const args = parseToolObject(step.arguments || '{}')
    return !!args && (args.fn == null || (typeof args.fn === 'string' && isReadOnlyBrowserScript(args.fn)))
  }
  return !!step.name && reads.has(step.name)
}

// Only effects on the live page belong in the operation journal. A tab
// switch, for instance, invalidates old proof without writing to the page.
export function changesPage(step: Step) {
  if (step.name === 'browser_eval') return !isPassivePageRead(step)
  if (step.name === 'browser_dialog') return parseToolObject(step.arguments)?.action !== 'get'
  if (step.name === 'browser_speech_input') return parseToolObject(step.arguments)?.action === 'arm'
  return !!step.name && pageActions.has(step.name)
}

export const invalidatesPageProof = (step: Step) =>
  step.name === 'browser_select_tab' || step.name === 'browser_dialog' || changesPage(step)
