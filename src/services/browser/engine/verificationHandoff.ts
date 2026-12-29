import { shallowReactive } from 'vue'

// A restored URL cannot recreate an in-page challenge. Keep only the live
// tab, never the challenge, account, page contents or a durable permission.
const handoffs = shallowReactive(new Map<string, ReturnType<typeof setTimeout>>())
export const verificationHandoffCount = () => handoffs.size
export const awaitingBrowserVerification = (id?: string) => Boolean(id && handoffs.has(id))
export const clearBrowserVerification = (id: string) => {
  const timer = handoffs.get(id)
  if (timer === undefined) return
  clearTimeout(timer)
  handoffs.delete(id)
}

export function observeBrowserVerification(id: string, page: {
  captcha?: boolean; protectedSnapshot?: boolean; busy?: boolean
}) {
  if (!id || page.busy) return
  if (page.captcha === false) {
    clearBrowserVerification(id)
    return
  }
  if (page.captcha !== true || page.protectedSnapshot !== true || handoffs.has(id)) return
  // Repeated reads must not keep an abandoned login open indefinitely.
  handoffs.set(id, setTimeout(() => handoffs.delete(id), 5 * 60_000))
}

if (import.meta.hot) import.meta.hot.dispose(() => {
  for (const id of handoffs.keys()) clearBrowserVerification(id)
})
