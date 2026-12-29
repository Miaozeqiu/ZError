import type { BrowserLocator } from './types'

export type PageRef = {
  id: string
  role: string
  name: string
  value?: string
  checked?: boolean
  disabled?: boolean
  expanded?: boolean
  nativeSelect?: { multiple: boolean; options: string[]; truncated?: boolean }
  /** Visible text beside the control, excluded from the locator and approval matching. */
  context?: string
  opensTab?: boolean
  framePath?: string
  locator: BrowserLocator
}

// Keep link destinations out of public refs, the model prompt and saved
// receipts. A destination expires with the exact snapshot that supplied it.
export const popupDestinations = new WeakMap<PageRef, string>()
export const linkDestinations = new WeakMap<PageRef, string>()
// Private identity for a view switch. Never a locator or authorization.
export const viewSwitches = new WeakMap<PageRef, { origin: number; path: string }>()
// An aria-expanded attribute alone does not identify a native disclosure.
// Keep the document stamp and visibility check local to the actual snapshot.
export const disclosureDocuments = new WeakMap<PageRef, { origin: number; hasBody: boolean }>()

type CachedLocator = BrowserLocator & {
  checked?: boolean
  disabled?: boolean
  visible: Pick<PageRef, 'name' | 'context' | 'opensTab' | 'expanded' | 'nativeSelect' | 'value'>
}
const cache = new Map<string, Record<string, CachedLocator>>()

export const rememberPageRefs = (browserId: string, refs: PageRef[]) => {
  if (!refs.length) { cache.delete(browserId); return }
  const map: Record<string, CachedLocator> = {}
  for (const ref of refs) {
    const key = String(ref.id || '').trim()
    if (!key || !ref.locator?.by || !ref.locator.value) continue
    map[key] = {
      by: ref.locator.by,
      value: ref.locator.value,
      name: ref.locator.name,
      visible: {
        name: ref.name,
        ...(ref.context ? { context: ref.context } : {}),
        ...(ref.opensTab ? { opensTab: true } : {}),
        ...(ref.expanded != null ? { expanded: ref.expanded } : {}),
        ...(ref.nativeSelect ? { nativeSelect: ref.nativeSelect, value: ref.value } : {}),
      },
      exact: ref.locator.exact,
      nth: ref.locator.nth,
      frame: ref.locator.frame,
      framePath: ref.locator.framePath,
      frameId: ref.locator.frameId,
      loaderId: ref.locator.loaderId,
      role: ref.role || ref.locator.role,
      ...(ref.locator.login ? { login: ref.locator.login } : {}),
      backend: Number(ref.locator.backend) > 0 ? Number(ref.locator.backend) : undefined,
      checked: ref.checked,
      disabled: ref.disabled,
    }
  }
  cache.set(browserId, map)
}

export const listCachedPageRefs = (browserId: string): PageRef[] => {
  const map = cache.get(browserId)
  if (!map) return []
  return Object.entries(map).map(([id, { visible, ...locator }]) => ({
    id,
    ...visible,
    role: String(locator.role || ''),
    name: String(visible.name || locator.name || (locator.by === 'text' || locator.by === 'label' ? locator.value : '') || ''),
    checked: locator.checked,
    disabled: locator.disabled,
    locator: { ...locator },
  }))
}

export const locatorFromCache = (browserId: string, ref: string) => {
  const cached = cache.get(browserId)?.[String(ref || '').trim()]
  if (!cached) return null
  // 快照上的可见名称用于审批判断，不改变实际定位条件。
  const { visible: _visible, ...locator } = cached
  return locator
}

export const isNativeSelectRef = (browserId: string, id: string) =>
  Boolean(cache.get(browserId)?.[id]?.visible?.nativeSelect)

const SNAPSHOT_REF = /^e\d+$/i

/** 兼容误放进 ref 的 CSS 选择器；快照引用使用 e 加数字的格式。 */
export const looksLikeCssSelector = (value: string) => {
  const raw = String(value || '').trim()
  if (!raw || SNAPSHOT_REF.test(raw)) return false
  return /[#.\[\]>=~:+]/.test(raw) || /^(input|button|textarea|select|a|form|label|div|span)\b/i.test(raw)
}

export const cssSelectorFromArgs = (ref: string, selector: string) => {
  const css = String(selector || '').trim()
  if (css) return css
  const raw = String(ref || '').trim()
  return looksLikeCssSelector(raw) ? raw : ''
}

export const resolveRefLocator = async (browserId: string, ref: string) => {
  const key = String(ref || '').trim()
  if (!key) return null
  return locatorFromCache(browserId, key)
}

export const publicRefs = (refs: PageRef[]) => refs.map((ref) => ({
  id: ref.id,
  role: ref.role,
  name: ref.name,
  ...(ref.value ? { value: ref.value } : {}),
  ...((ref.role === 'checkbox' || ref.role === 'radio') && typeof ref.checked === 'boolean' ? { checked: ref.checked } : {}),
  ...(ref.disabled ? { disabled: true } : {}),
  ...(ref.expanded != null ? { expanded: ref.expanded } : {}),
  ...(ref.nativeSelect ? { nativeSelect: ref.nativeSelect } : {}),
  ...(ref.context ? { context: ref.context } : {}),
  ...(ref.opensTab ? { opensTab: true } : {}),
}))
