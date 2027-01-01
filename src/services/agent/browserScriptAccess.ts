import { hasWrittenLogin } from '../browser/engine/loginFrame'
import { cachedPageSnap } from '../browser/engine/pageSnap'

// A wait can outlive the document it started on. Do not reuse a previous
// permission to evaluate after a login has been filled or a protected page opens.
export async function protectedScriptPage(browserId: string, readUrl: () => string | Promise<string>) {
  if (hasWrittenLogin(browserId)) return true
  const page = cachedPageSnap(browserId)
  if (!page?.protectedSnapshot) return false
  const url = await readUrl()
  return !url || !page.url || page.url === url || hasWrittenLogin(browserId)
}

export const protectedScriptHint = '当前登录页受保护，未执行脚本。请用 browser_get_page 核对当前页面。'
