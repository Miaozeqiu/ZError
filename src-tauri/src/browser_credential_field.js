// Shared by WebView2, CEF and system WebViews. Autocomplete is a token list.
// Never use labels, placeholders or the proposed value to identify a password.
(function credentialField(el, purpose = 'fill') {
  const masked = el.matches('input[type="password" i]')
  const password = masked || el.matches('input[autocomplete~="current-password" i]')
  const newPassword = el.matches('input[autocomplete~="new-password" i]')
  const code = el.matches('input[autocomplete~="one-time-code" i]')
  const username = el.matches('input[autocomplete~="username" i]')
  const card = el.matches('input[autocomplete*="cc-" i]')
  // Only the native secure write calls these branches. A visible password,
  // OTP or credit card field must never be treated as a username slot.
  if (purpose === 'site' || purpose === 'verified-login') {
    if (code || card || el.localName !== 'input') return false
    if (masked) return !username && (!newPassword || purpose === 'verified-login')
    return !password && !newPassword && ['text', 'tel', 'email', 'number'].includes(el.type)
  }
  if (purpose === 'verification-code') return el.type === 'text' && !password && !newPassword && !username && !card
  // A username or a sign-up field alone cannot prove a login form.
  if (purpose === 'login') return (password || code) && !newPassword && !el.readOnly &&
    !el.matches(':disabled') && !el.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]')
  const credential = password || newPassword || username || !!el.closest('[data-zerror-private]')
  // One-time codes can be entered separately. Never echo their contents.
  return credential || card || (purpose === 'snapshot' && code)
})
