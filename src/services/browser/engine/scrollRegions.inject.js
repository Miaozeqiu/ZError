// Shared by snapshot discovery and the actual scroll. Do not store live DOM
// handles, selectors from page text, or page globals across tool calls.
function __zeScrollRegions(doc, framePath, budget, accept) {
  const root = doc.body;
  if (!root || budget.left <= 0 || budget.nodes <= 0) return;
  const win = doc.defaultView;
  const nodes = doc.createTreeWalker(root, 1);
  let el;
  while (budget.left > 0 && budget.nodes-- > 0 && (el = nodes.nextNode())) {
    if (!el.matches('div,section,main,aside,ul,ol,nav,article,tbody,pre,[role],[aria-label]') ||
        el === doc.scrollingElement || el.clientHeight < 48 || el.clientWidth < 60 ||
        el.closest('input,textarea,select,button,[contenteditable]:not([contenteditable=false]),[role=textbox]')) continue;
    const max = el.scrollHeight - el.clientHeight;
    if (max < 4 || !/^(auto|scroll|overlay)$/.test(win.getComputedStyle(el).overflowY) || !__zePainted(el)) continue;
    const rect = el.getBoundingClientRect();
    const clean = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const labelled = (el.getAttribute('aria-labelledby') || '').trim().split(/\s+/).slice(0, 3)
      .map(id => id && doc.getElementById(id)).filter(other => other && __zePainted(other))
      .map(other => other.innerText || other.textContent).join(' ');
    const heading = el.previousElementSibling?.matches('h1,h2,h3,h4,[role=heading]') ? el.previousElementSibling
      : el.querySelector(':scope > :is(h1,h2,h3,h4,[role=heading])');
    const label = clean(labelled || el.getAttribute('aria-label') || el.title ||
      (heading && __zePainted(heading) ? heading.innerText || heading.textContent : ''));
    const steps = [];
    let node = el;
    while (node && node !== root && steps.length < 40) {
      steps.push([node.localName, node.id, Array.prototype.indexOf.call(node.parentElement.children, node)]);
      node = node.parentElement;
    }
    if (node !== root) continue;
    const key = JSON.stringify([win.performance.timeOrigin, win.location.href, framePath, steps, label]);
    if (key.length > 6000) continue;
    // A compact handle for this document. Always recheck the full descriptor.
    let code = 0;
    for (let i = 0; i < key.length; i++) code = (Math.imul(code, 31) + key.charCodeAt(i)) >>> 0;
    budget.left--;
    const region = { id: 's' + code.toString(36), key, framePath, label,
      top: Math.round(el.scrollTop), max, x: Math.round(rect.left), y: Math.round(rect.top) };
    accept(el, region);
  }
}
