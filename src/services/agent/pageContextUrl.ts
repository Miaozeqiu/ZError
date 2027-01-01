// A veto for unsolicited visual suggestions and one-turn attachments only.
// Never use a URL match to identify a password field or grant a login.
const privateComponents = new Set([
  'login', 'signin', 'passport', 'auth', 'oauth', 'sso', 'captcha', 'password',
  'checkout', 'payment', 'pay', 'token', 'accesstoken', 'refreshtoken', 'idtoken',
  'apikey', 'session', 'sessionid', 'secret', 'code',
])

function isPrivateComponent(component: string) {
  const words = component.split(/[-_\s]/u)
  return words.some((word, index) => privateComponents.has(word)
    || (index > 0 && privateComponents.has(words[index - 1] + word))
    || ['passport', 'oauth'].includes(word.replace(/\d+$/, '')))
}

export function allowsPageContext(address: string) {
  try {
    const url = new URL(address)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false
    // Include hash routes and encoded redirect destinations. Separators split
    // URL components, so an ordinary slug such as "payments-guide" is distinct.
    const components = [url.hostname, url.pathname, url.search, url.hash]
    return components.every(part => !decodeURIComponent(part).toLowerCase()
      .split(/[/:?&#.+=;]/u).some(isPrivateComponent))
  } catch { return false }
}
