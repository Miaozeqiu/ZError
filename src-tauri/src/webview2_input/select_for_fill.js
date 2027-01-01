(function (phase, credentialField) {
  // Only change focus and the selection in this isolated world. The native
  // caller inserts text once and verifies it against the original object.
  const editable = () => this.isConnected && !this.readOnly &&
    !this.matches(':disabled,[aria-disabled="true"],[aria-readonly="true"]') &&
    !this.closest('[inert]') && (this.isContentEditable || this.tagName === 'TEXTAREA' ||
      (this.tagName === 'INPUT' && !/^(?:file|hidden|checkbox|radio|button|submit|reset|image|color|range)$/.test(this.type)));
  if (credentialField(this)) return phase === 'focus' ? 'credential' : false;
  if (!editable()) return false;
  if (phase === 'focus') this.focus();
  if (phase === 'focus' && credentialField(this)) return 'credential';
  const focused = () => {
    if (!editable() || !this.ownerDocument.hasFocus()) return false;
    const pin = this.ownerDocument.defaultView?.__zeShadowInputPins?.get?.(this);
    if ((this.getRootNode()?.host && !pin) || (pin && !pin())) return false;
    let el = this;
    while (el) {
      const root = el.getRootNode();
      if (root.activeElement !== el) return false;
      el = root.host;
    }
    return true;
  };
  if (!focused()) return false;
  if (this.tagName === 'TEXTAREA' ||
      (this.tagName === 'INPUT' && ['text', 'search', 'url', 'tel'].includes(this.type))) {
    if (phase !== 'verify' && this.value.length) this.setSelectionRange(0, this.value.length);
    return focused() && this.selectionStart === 0 && this.selectionEnd === this.value.length ? 'range' : false;
  }
  // Rich editors and inputs without a text selection API retain native keys.
  return 'keyboard';
})
