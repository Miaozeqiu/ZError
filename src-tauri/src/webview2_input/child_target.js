(function (phase, expectedURL) {
  const fail = reason => ({ ok: false, reason });
  if (this.nodeType !== 1) return fail(this.reason || 'not_found');
  if (window === top || location.href !== expectedURL || !this.isConnected || this.ownerDocument !== document) return fail('stale');
  const restricted = node => node?.closest('[data-zerror-private],input[type=password],input[type=file],input[autocomplete~="username" i],input[autocomplete~="current-password" i],input[autocomplete~="new-password" i],input[autocomplete~="one-time-code" i],input[autocomplete~="cc-number" i],input[autocomplete~="cc-csc" i]');
  if (restricted(this) || restricted(this.closest('label')?.control)) return fail('private_input');
  if (this.matches(':disabled,[aria-disabled="true"]') || this.closest('[inert]')) return fail('disabled');
  const plain = this instanceof HTMLTextAreaElement ||
    (this instanceof HTMLInputElement && ['text', 'search'].includes(this.type));
  if (!plain || this.readOnly || this.getAttribute('aria-readonly') === 'true') return fail('readonly');
  if (phase === 'focused' || phase === 'selected') {
    if (!document.hasFocus() || document.activeElement !== this) return fail('focus_changed');
    if (phase === 'selected' && (this.selectionStart !== 0 || this.selectionEnd !== this.value.length)) return fail('selection_changed');
  }
  if (phase === 'scroll') this.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  const r = this.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (r.width < 1 || r.height < 1 || !this.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return fail('hidden');
  const hit = document.elementFromPoint(x, y);
  if (!hit || !(hit === this || this.contains(hit)) || hit.matches('iframe,frame,embed,object') ||
      restricted(hit) || restricted(hit.closest('label')?.control)) return fail('covered');
  return { ok: true, x, y, width: innerWidth, height: innerHeight };
})
