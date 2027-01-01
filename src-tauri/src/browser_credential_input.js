// The preflight returns slot metadata only. For writes, false means no input
// was dispatched. A changed field after dispatch has an uncertain result.
(function (credentialField, purpose, origin, type, value) {
  const valid = () => this instanceof HTMLInputElement && this.isConnected &&
    this.ownerDocument === document && !this.matches(':disabled,[aria-disabled="true"]') &&
    !this.readOnly && !this.closest('[inert],[hidden],[aria-hidden="true"]') &&
    ['site', 'verified-login', 'verification-code'].includes(purpose) && credentialField(this, purpose) &&
    this.getClientRects().length > 0 && this.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  if (origin === undefined) return valid() ? { origin: location.origin, type: this.type } : null
  const sameTarget = () => valid() && location.origin === origin && this.type === type
  if (typeof value !== 'string' || !sameTarget()) return false
  this.scrollIntoView({ block: 'center', inline: 'nearest' })
  this.focus()
  if (!sameTarget()) return false
  const box = this.getBoundingClientRect()
  const root = this.getRootNode()
  if (root.activeElement !== this || root.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) !== this) return false
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  if (!descriptor?.set || !descriptor.get) return false
  this.setAttribute('data-zerror-private', 'true')
  descriptor.set.call(this, value)
  this.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  this.dispatchEvent(new Event('change', { bubbles: true }))
  return this.isConnected && descriptor.get.call(this) === value ? true : null
})
