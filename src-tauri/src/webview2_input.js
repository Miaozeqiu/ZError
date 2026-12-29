(function (loc, documentOnly = false, shadowControl) {
  const fail = reason => ({ reason });
  const compact = value => String(value || '').replace(/\s+/g, ' ').trim();
  const label = el => compact(el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id=>el.ownerDocument.getElementById(id)?.textContent || '').join(' ').trim() || el.labels?.[0]?.textContent || el.getAttribute('placeholder') || el.textContent);
  const role = el => el.getAttribute('role')?.toLowerCase() || ({BUTTON:'button', A:'link', TEXTAREA:'textbox', SELECT:'combobox', H1:'heading', H2:'heading', H3:'heading', H4:'heading'}[el.tagName]) || (el.tagName === 'INPUT' ? ({checkbox:'checkbox',radio:'radio',button:'button',submit:'button',image:'button'}[el.type] || 'textbox') : '');
  const matches = (want, got) => loc.exact ? compact(want) === compact(got) : compact(got).includes(compact(want));
  // Extra snapshot controls use the rendered label. Block siblings contribute
  // a line break in innerText, but no separator at all in textContent.
  const textMatches = el => {
    const value = label(el);
    if (matches(loc.value, value)) return true;
    if (loc.by !== 'text' || !loc.exact) return false;
    const caption = el.getAttribute('aria-label') || el.getAttribute('title');
    if (caption) return matches(loc.value, caption);
    // Avoid forcing layout for each element on large pages. Only a full
    // rendered match is accepted, never the whitespace-free comparison.
    return el.childElementCount > 0 && value.replace(/\s/g, '') === compact(loc.value).replace(/\s/g, '') &&
      matches(loc.value, el.innerText);
  };
  const docs = [];
  // This locator runs standalone in an isolated WebView2 world. Match the
  // rendered tree used by visibleDom.inject.js before assigning ordinals.
  const exposure = new WeakMap();
  function exposed(el, depth = 0) {
    if (!el) return true;
    if (depth > 160) return false;
    if (exposure.has(el)) return exposure.get(el);
    const parent = el.assignedSlot || el.parentElement || el.parentNode?.host;
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    const shown = !el.matches('[hidden], [inert], [aria-hidden="true"]') &&
      !(el.parentElement?.shadowRoot?.nodeType === 11 && !el.assignedSlot) &&
      (!parent || parent.localName !== 'details' || parent.open ||
        (el.localName === 'summary' && parent.querySelector(':scope > summary') === el)) &&
      style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' &&
      Number(style.opacity || 1) !== 0 && exposed(parent, depth + 1);
    exposure.set(el, shown);
    return shown;
  }
  function painted(el) {
    return exposed(el) && Array.from(el.getClientRects()).some(r => r.width >= 2 && r.height >= 2);
  }
  function walk(win, path, depth) {
    if (depth > 16 || docs.length >= 128) return;
    try {
      if (depth && !loc.fileInput && win.frameElement && !painted(win.frameElement)) return;
      const hint = loc.frame || '';
      if ((!loc.framePath || loc.framePath === path) && (!hint || hint === win.name || hint === win.frameElement?.id || win.location.href.includes(hint))) docs.push(win.document);
      for (let i=0;i<win.frames.length;i++) walk(win.frames[i], path ? path+'/'+i : String(i), depth+1);
    } catch {}
  }
  if (loc.by === 'shadow') {
    // Only a bound ref from a single same-origin document is eligible.
    // Never search the main document or another frame by label on a miss.
    if (!shadowControl || documentOnly || loc.frame || loc.fileInput || loc.nth || loc.backend ||
        loc.frameId || loc.loaderId || typeof loc.value !== 'string') return fail('invalid');
    let win = window;
    try {
      const path = loc.framePath ? loc.framePath.split('/') : [];
      if (path.length > 4) return fail('invalid');
      for (const index of path) {
        if (!/^\d+$/.test(index)) return fail('invalid');
        win = win.frames[Number(index)];
        if (!win?.frameElement || !painted(win.frameElement)) return fail('hidden');
      }
      const target = shadowControl(win.document, loc.value);
      return target && painted(target) ? target : fail('invalid');
    } catch { return fail('invalid'); }
  }
  if (documentOnly) docs.push(documentOnly === true ? document : documentOnly);
  else walk(window, '', 0);
  let pool = [];
  for (const doc of docs) {
    let nodes;
    if (loc.by === 'css') nodes = [...doc.querySelectorAll(loc.value)];
    else {
      nodes = [...doc.querySelectorAll(loc.by === 'role' ? 'button,a,input,textarea,select,h1,h2,h3,h4,[role]' : loc.by === 'label' ? 'input,textarea,select,[contenteditable]' : 'body *')].filter(el =>
        loc.by === 'role' ? role(el) === loc.value && (!loc.name || matches(loc.name,label(el))) : textMatches(el));
      if (loc.by === 'text') nodes = nodes.filter(el => !nodes.some(child => child !== el && el.contains(child)));
    }
    pool.push(...nodes.filter(el => el.isConnected && (loc.fileInput
      ? el.matches('input[type="file"]')
      : painted(el))));
    if (pool.length > 512) return fail('ambiguous');
  }
  if (loc.nth > 0) return pool[loc.nth-1] || fail('not_found');
  // A snapshot's full accessible name can also be a prefix of another
  // control. Preserve explicit ordinals and never guess between equal names.
  if (pool.length > 1 && loc.by === 'role' && loc.name && !loc.exact) {
    const exact = pool.filter(el => label(el) === compact(loc.name));
    if (exact.length === 1) return exact[0];
  }
  return pool.length === 1 ? pool[0] : fail(pool.length ? 'ambiguous' : 'not_found');
})
