// Both the snapshot and the isolated native input world use this binding.
// Each -1 crosses an explicit open shadow boundary. No selector or field
// value is copied from the page to resolve an action.
(function shadowControl(doc, input) {
  const resolve = typeof input === 'string';
  let el = input;
  if (resolve) {
    if (input.length > 4096) return null;
    let path;
    try { path = JSON.parse(input)[0]; } catch { return null; }
    if (!Array.isArray(path) || path.length > 96) return null;
    el = doc;
    for (const index of path) {
      if (!Number.isInteger(index) || index < -1) return null;
      el = index === -1 ? el.shadowRoot : el.children?.[index];
      if (!el) return null;
    }
  }
  if (!el?.isConnected || el.ownerDocument !== doc || !el.getRootNode().host) return null;
  const path = [], hosts = [];
  for (let at = el; at !== doc;) {
    if (path.length >= 96 || hosts.length > 8) return null;
    if (at.nodeType === 11) {
      if (!at.host || at.host.shadowRoot !== at) return null;
      path.push(-1);
      at = at.host;
      hosts.push([at.localName, at.id]);
    } else {
      if (at.matches('[hidden],[inert],[aria-hidden="true"],[data-zerror-private],[contenteditable]:not([contenteditable=false])')) return null;
      const parent = at.parentNode;
      if (!parent?.children || parent.children.length > 5000) return null;
      const index = Array.prototype.indexOf.call(parent.children, at);
      if (index < 0) return null;
      path.push(index);
      at = parent;
    }
  }
  const tag = el.localName;
  if (el.matches('input[autocomplete~="one-time-code" i],[autocomplete*="cc-" i],[autocomplete*="password" i]')) return null;
  let role = el.getAttribute('role') || '';
  if (tag === 'input') {
    if (['text','search','url','tel','email','number'].includes(el.type)) role = 'textbox';
    else if (['radio','checkbox'].includes(el.type)) role = el.type;
    else return null;
  } else if (tag === 'textarea') role = 'textbox';
  else if (tag === 'select') role = 'combobox';
  else if (tag === 'button' || tag === 'summary') role = 'button';
  else if (tag === 'a' && el.hasAttribute('href')) role = 'link';
  else if (!['link','button','menuitem','tab'].includes(role)) return null;
  const root = el.getRootNode();
  function text(node) {
    if (!node) return '';
    const walker = doc.createTreeWalker(node, 4);
    let label = '';
    for (let i = 0, t; i < 64 && (t = walker.nextNode()); i++) {
      const p = t.parentElement;
      if (!p || p.closest('input,select,textarea,script,style,[hidden],[aria-hidden="true"],[data-zerror-private]')) continue;
      const style = doc.defaultView.getComputedStyle(p);
      if (style.display !== 'none' && style.visibility !== 'hidden') label += t.data.slice(0, 128);
    }
    return label.trim();
  }
  const name = String(el.getAttribute('aria-label') ||
    (el.getAttribute('aria-labelledby') || '').split(/\s+/).slice(0,4).map(id => id && text(root.getElementById(id))).join(' ').trim() ||
    text(el.labels?.[0]) || el.getAttribute('placeholder') || el.title || text(el)).replace(/\s+/g, ' ').trim();
  if (!name || name.length > 160) return null;
  // An untyped <button> has type "submit" even outside a form. Do not
  // manufacture a submit hint. Keep explicit types, actual form association
  // and destinations so permission checks still see meaningful changes.
  const form = el.form && ['id', 'action', 'method', 'target'].map(key =>
    doc.defaultView.Element.prototype.getAttribute.call(el.form, key));
  const kind = tag === 'button' && !form && !el.hasAttribute('type') ? 'button' : el.type;
  const value = JSON.stringify([path.reverse(), doc.defaultView.performance.timeOrigin, hosts, tag, el.id,
    kind, role, name, el.getAttribute('name'), el.getAttribute('href'), el.getAttribute('target'),
    el.getAttribute('formaction'), el.getAttribute('formmethod'), el.getAttribute('formtarget'), form]);
  if (value.length > 1024) return null;
  if (!resolve) return { role, name, value };
  if (input !== value) return null;
  // Recheck the same object after scrolling and on focus, without adding
  // attributes to the DOM or exposing the private binding to the page.
  const pins = doc.defaultView.__zeShadowInputPins ??= new WeakMap();
  pins.set(el, () => shadowControl(doc, el)?.value === input);
  return el;
})
