(function (point, focused, expectedURL) {
  const fail = reason => ({ ok: false, reason });
  // Resolve the frame owner in the parent's isolated world. No cross-origin
  // window access, CSS selector guessing, or fallback to top-level controls.
  if (window !== top || location.href !== expectedURL || !(this instanceof HTMLIFrameElement) ||
      !this.isConnected || this.ownerDocument !== document || this.hasAttribute('sandbox') ||
      this.closest('[inert],[data-zerror-private]')) return fail('invalid');
  if (!this.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return fail('hidden');
  if (focused && (!document.hasFocus() || document.activeElement !== this)) return fail('focus_changed');
  if (!point) {
    this.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    return { ok: true };
  }
  // A positive, axis-aligned CSS scale can be projected from the content box.
  // Do not guess a point for flips, rotated/perspective surfaces or pinch zoom.
  if (window.visualViewport && (visualViewport.scale !== 1 || visualViewport.offsetLeft || visualViewport.offsetTop)) return fail('invalid');
  for (let el = this; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.perspective !== 'none' || style.rotate !== 'none' || style.scale !== 'none' || style.offsetPath !== 'none') return fail('invalid');
    if (style.transform !== 'none') {
      const m = new DOMMatrixReadOnly(style.transform);
      if (!m.is2D || m.a <= 0 || m.d <= 0 || m.b || m.c) return fail('invalid');
    }
  }
  const s = getComputedStyle(this), r = this.getBoundingClientRect();
  const left = parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft);
  const right = parseFloat(s.borderRightWidth) + parseFloat(s.paddingRight);
  const up = parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop);
  const down = parseFloat(s.borderBottomWidth) + parseFloat(s.paddingBottom);
  const w = parseFloat(s.width) - (s.boxSizing === 'border-box' ? left + right : 0);
  const h = parseFloat(s.height) - (s.boxSizing === 'border-box' ? up + down : 0);
  if (!(w > 0 && h > 0 && point.x >= 0 && point.x < point.width && point.y >= 0 && point.y < point.height) ||
      Math.abs(w - point.width) > 1 || Math.abs(h - point.height) > 1) return fail('invalid');
  const x = r.left + (left + point.x) * r.width / (left + w + right);
  const y = r.top + (up + point.y) * r.height / (up + h + down);
  if (!Number.isFinite(x) || !Number.isFinite(y) || document.elementFromPoint(x, y) !== this) return fail('covered');
  return { ok: true, x, y };
})
