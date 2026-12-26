// Read non-interactive evidence separately. It must never consume a ref, change
// nth matching, or turn a piece of page text into a clickable target.
function __zeSemanticText(doc, path, controls, budget) {
  const rows = 'tr, [role="row"], li, [role="listitem"], article, [role="article"]';
  // A short article can be one result card. A full article must keep its
  // paragraphs, headings and nested lists in their own reading order.
  const cards = new WeakMap();
  function isRow(el) {
    if (!el) return false;
    if (!el.matches('article, [role="article"]')) return true;
    if (!cards.has(el)) cards.set(el, !el.querySelector('h1,h2,h3,h4,article,section,table,ul,ol,p ~ p,[role="article"],[role="list"]'));
    return cards.get(el);
  }
  const status = '[role="status"], [role="alert"], [aria-live]:not([aria-live="off"]), [aria-busy="true"]';
  const blocks = rows + ', ' + status + ', p, dt, dd, figcaption, output, main, section, [role="main"], [role="region"]';
  const skip = 'script, style, template, noscript, input, select, option, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [hidden], [inert], [aria-hidden="true"]';
  const visible = new WeakMap();
  function shown(el) {
    if (!el) return true;
    if (visible.has(el)) return visible.get(el);
    const style = doc.defaultView.getComputedStyle(el);
    const ok = !el.matches(skip) && style.display !== 'none' && style.visibility !== 'hidden' &&
      style.visibility !== 'collapse' && Number(style.opacity || 1) !== 0 && shown(el.parentElement);
    visible.set(el, ok);
    return ok;
  }
  const targets = new Map();
  for (const [el, ref] of controls) {
    const row = el.closest(rows);
    if (!isRow(row) || row === el) continue;
    if (!targets.has(row)) targets.set(row, []);
    targets.get(row).push(ref);
  }
  let visits = 0;
  function read(root, row) {
    const pieces = [];
    let length = 0;
    function walk(el, depth) {
      if (depth > 16) return;
      for (let n = el.firstChild; n && length < 240 && visits < 5000; n = n.nextSibling) {
        visits++;
        if (n.nodeType === 3) {
          const text = n.data.slice(0, 512).replace(/\s+/g, ' ').trim();
          if (text) { pieces.push(text); length += text.length; }
        } else if (n.nodeType === 1 && !controls.has(n) && !n.matches(row ? rows : blocks) && shown(n)) {
          walk(n, depth + 1);
        }
      }
    }
    walk(root, 0);
    const text = pieces.join(' ');
    return text.length > 240 ? text.slice(0, 239) + '…' : text;
  }
  const lines = [];
  const anchors = Array.from(controls);
  let cursor = 0;
  let remaining = Math.min(4800, budget.chars);
  for (const el of doc.querySelectorAll(blocks)) {
    if (remaining < 1 || lines.length >= 100 || visits >= 5000 || --budget.nodes < 0) {
      budget.truncated = true;
      break;
    }
    const row = el.matches(rows) && isRow(el);
    const busy = el.getAttribute('aria-busy') === 'true';
    if (!busy && (controls.has(el) || (!row && isRow(el.closest(rows))))) continue;
    if (!__zePainted(el) || !shown(el)) continue;
    const text = read(el, row);
    if (!text && !busy) continue;
    const linked = targets.get(el);
    if (linked && !busy && text.length <= 120) {
      for (const ref of linked) {
        if (remaining <= 0) break;
        if (text === ref.name) continue;
        ref.context = text.slice(0, 120);
        remaining -= ref.context.length;
        budget.chars -= ref.context.length;
      }
      continue;
    }
    const role = el.matches(status) ? 'status' : row ? (el.matches('tr, [role="row"]') ? 'row' : 'item') : 'text';
    // Keep headings and data in reading order. Capture the frame-local
    // position before the host renumbers refs across frames.
    while (cursor < anchors.length && !(el.compareDocumentPosition(anchors[cursor][0]) & 4)) cursor++;
    const before = cursor < anchors.length ? Number(anchors[cursor][1].id.slice(1)) : undefined;
    lines.push({ role, text, framePath: path, busy, before });
    remaining -= text.length + 16;
    budget.chars -= text.length + 16;
  }
  return lines;
}
