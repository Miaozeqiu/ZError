(function (text) {
  if (!this.isConnected) return false;
  if (!this.isContentEditable) return this.value === text;
  let actual = this.textContent;
  // Chromium inserts a run of DIVs for multiline Input.insertText. An
  // otherwise empty block's BR is a caret placeholder, not an extra line.
  // textContent alone can also make two distinct lines look like one.
  if (this.querySelector?.('div,br,p')) {
    const lines = [];
    let inline = '';
    for (const child of this.childNodes) {
      if (child.nodeType === 3) inline += child.data;
      else if (child.nodeName === 'BR') inline += '\n';
      else if (child.nodeName === 'DIV' || child.nodeName === 'P') {
        if (inline) { lines.push(inline); inline = ''; }
        if (child.childElementCount && !(child.childNodes.length === 1 && child.firstChild.nodeName === 'BR')) return false;
        lines.push(child.textContent);
      } else return false;
    }
    if (inline) lines.push(inline);
    actual = lines.join('\n');
    text = text.replace(/\r\n/g, '\n');
  }
  if (actual === text) return true;
  // UEditor leaves a caret sentinel in an initially empty body. Ignore
  // only that trailing marker, never whitespace or embedded characters.
  return this.tagName === 'BODY' && this.classList.contains('view') &&
    actual === text + '\u200b';
})
