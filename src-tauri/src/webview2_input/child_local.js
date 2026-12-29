(function (loc, locate) {
  // Returning null solely documents an inaccessible child. A readable frame
  // returns its own locator result (including not_found), never another route.
  if (!this.isConnected || !this.matches('iframe,frame')) throw new Error('Owner changed');
  const doc = this.contentDocument;
  if (!doc) return null;
  let win = doc.defaultView;
  if (!win || win.frameElement !== this) throw new Error('Owner changed');
  for (let depth = 0; win !== top; depth++) {
    const owner = win.frameElement;
    if (depth >= 16 || !owner?.isConnected || owner.contentDocument !== win.document ||
        owner.ownerDocument !== win.parent.document) throw new Error('Unverified ancestor');
    win = win.parent;
  }
  return locate(loc, doc);
})
