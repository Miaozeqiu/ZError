(function (text) {
  if (!this.isConnected) return false;
  if (!this.isContentEditable) return this.value === text;
  if (this.textContent === text) return true;
  // UEditor leaves a caret sentinel in an initially empty body. Ignore
  // only that trailing marker, never whitespace or embedded characters.
  return this.tagName === 'BODY' && this.classList.contains('view') &&
    this.textContent === text + '\u200b';
})
