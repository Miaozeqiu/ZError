// The reference is a handle, not permission to read or fill a secret. The
// native vault still verifies the slot, kind, target origin and input type.
export const SECRET_PREFIX = '{{secret:'

export function secretReferenceEnd(text: string, offset: number): number {
  if (!text.startsWith(SECRET_PREFIX, offset)) return -1
  const start = offset + SECRET_PREFIX.length
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') return -1
    if (text[i] === '}') return i > start && text[i + 1] === '}' ? i + 2 : -1
  }
  return -1
}

export const isSecretReference = (value: unknown): value is string =>
  typeof value === 'string' && secretReferenceEnd(value, 0) === value.length

export function secureLoginOrigin(raw?: string): string {
  if (!raw || !URL.canParse(raw)) return ''
  const url = new URL(raw)
  return url.protocol === 'https:' && !url.username && !url.password ? url.origin : ''
}

export type LoginField = 'account' | 'password'
export const siteSecretReference = (site: string, field: LoginField) =>
  `{{secret:site/${site}/${field}}}`

export function siteSecretSlot(reference: unknown) {
  if (!isSecretReference(reference)) return
  const [kind, site, field, extra] = reference.slice(SECRET_PREFIX.length, -2).split('/')
  if (kind === 'site' && site && extra === undefined && (field === 'account' || field === 'password')) {
    return { site, field } as const
  }
}
