// Only the first direct summary toggles a native disclosure, even if the
// details element contains other summaries or nested disclosures.
function __zeDisclosure(el) {
  return el.localName === 'summary' && el.parentElement?.localName === 'details' &&
    el.parentElement.querySelector(':scope > summary') === el;
}

const __zeExposure = new WeakMap();
function __zeExposed(el, depth = 0) {
  if (!el) return true;
  if (__zeExposure.has(el)) return __zeExposure.get(el);
  if (depth > 160) return false;
  // The rendered parent of slotted content is the slot. Unassigned light
  // children of an open shadow host do not participate in the visible tree.
  const parent = el.assignedSlot || el.parentElement || el.parentNode?.host;
  const visible = !(el.parentElement?.shadowRoot?.nodeType === 11 && !el.assignedSlot) &&
    !el.matches('[hidden], [inert], [aria-hidden="true"]') &&
    (!parent || parent.localName !== 'details' || parent.open || __zeDisclosure(el)) &&
    __zeExposed(parent, depth + 1) && (!parent || __zeStyled(parent));
  __zeExposure.set(el, visible);
  return visible;
}
const __zeStyleCache = new WeakMap();
function __zeStyled(el) {
  if (!__zeStyleCache.has(el)) {
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    __zeStyleCache.set(el, style.display !== 'none' && style.visibility !== 'hidden' &&
      style.visibility !== 'collapse' && Number(style.opacity || 1) !== 0);
  }
  return __zeStyleCache.get(el);
}

function __zePainted(el) {
  if (!el || !el.ownerDocument) return false;
  try {
    if (!__zeExposed(el) || !__zeStyled(el)) return false;
    const box = el.getBoundingClientRect();
    // Some tab panels are parked far to the left while still reporting a
    // full size. Preserve scrollable content and items further down the page.
    const view = el.ownerDocument.defaultView;
    if (box.right + view.scrollX < -Math.max(960, view.innerWidth) && view.getComputedStyle(el).direction !== 'rtl') return false;
    return box.width >= 2 && box.height >= 2;
  } catch { return false; }
}

function __zeFrameShown(win){
  try {
    if (!win || win === window) return true;
  } catch (e) { return true; }
  var cur = win;
  for (var g = 0; g < 8; g++) {
    var fe = null;
    try { fe = cur.frameElement; } catch (e2) { return false; }
    if (!fe) return true;
    if (!__zePainted(fe)) return false;
    var parent = null;
    try { parent = cur.parent; } catch (e3) { return false; }
    if (!parent || parent === cur) return true;
    cur = parent;
    try { if (cur === window) return true; } catch (e4) { return true; }
  }
  return true;
}
