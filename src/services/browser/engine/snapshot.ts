import { SAME_ORIGIN_FRAMES, asObject, evalBrowserView } from '../eval'
import { documentRecord } from '../documents'
import { loginNotice, loginRefs, readLoginFrame } from './loginFrame'
import { callProtocol } from '../protocol'
import { disclosureDocuments, linkDestinations, popupDestinations, viewSwitches, rememberPageRefs, type PageRef } from './refs'
import { beginPageSnap, rememberPageSnap } from './pageSnap'
import menuTriggers from './menuTriggers.inject.js?raw'
import visibleDom from './visibleDom.inject.js?raw'
import nativeSelect from './nativeSelect.inject.js?raw'
import semanticText from './semanticText.inject.js?raw'
import regionScan from './scrollRegions.inject.js?raw'
import { snapshotRegions, type ScrollRegion } from './scrollRegions'
import discovery from './discovery.inject.js?raw'
import shadowControl from '../../../../src-tauri/src/webview2_input/shadow.js?raw'
import credentialField from '../../../../src-tauri/src/browser_credential_field.js?raw'

const SNAPSHOT_LIMIT = 220

const snapshotScript = (search: boolean, shadow = false) => `(function(){
${SAME_ORIGIN_FRAMES}
${menuTriggers}
${visibleDom}
${nativeSelect}
${semanticText}
${regionScan}
${discovery}
const __zeShadowControl = ${shadow ? shadowControl : 'null'};
const __zeCredentialField = ${credentialField};
function __zeChromeName(el){
  try {
    var t = String(el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim();
    return t.length && t.length <= 40 ? t : '';
  } catch (e) { return ''; }
}
function __zeChromeWord(value){ return String(value || '').replace(/\\s+/g, ' ').trim(); }
function __zeEsc(id){
  return String(id || '').replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
}
function __zeAssocLabel(el){
  if (!el || !el.ownerDocument) return null;
  try {
    if (el.labels && el.labels.length) return el.labels[0];
    var id = el.id;
    if (id) {
      var lab = el.ownerDocument.querySelector('label[for="' + __zeEsc(id) + '"]');
      if (lab) return lab;
    }
    return el.closest ? el.closest('label') : null;
  } catch (e) { return null; }
}
function __zeLabel(el){
  if (!el) return '';
  const searchName = __zeSearchName(el);
  if (searchName) return searchName;
  var tag = String(el.tagName || '').toLowerCase();
  var type = tag === 'input' ? String(el.type || '').toLowerCase() : '';
  var skipValue = type === 'checkbox' || type === 'radio';
  var titled = '';
  try { titled = el.getAttribute('aria-label') || el.getAttribute('title') || ''; } catch (e) {}
  titled = String(titled || '').replace(/\\s+/g, ' ').trim();
  var ph = '';
  if (!skipValue) {
    try { ph = String(el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim(); } catch (ePh) { ph = ''; }
  }
  // 用户手动输入、尚未登记到凭据库的密码也不能成为控件名称。
  if (__zeCredentialField(el, 'snapshot')) {
    var passwordLabel = __zeAssocLabel(el);
    return titled || ph || String(passwordLabel && passwordLabel.textContent || '').trim().slice(0, 40) || (type === 'password' ? '密码' : '输入框');
  }
  var t = '';
  if (ph && titled && ph !== titled && (tag === 'input' || tag === 'textarea')) t = ph;
  else t = titled;
  // An editable value is not a control name or an independent search result.
  var editable = tag === 'textarea' || (tag === 'input' && !/^(submit|button|image|reset)$/.test(type));
  if (!t && !skipValue) {
    try { t = ph || (editable || el.shadowRoot ? '' : el.innerText || el.textContent || el.value || ''); } catch (e2) {}
  }
  t = String(t || '').replace(/\\s+/g, ' ').trim();
  if (t && t !== 'on' && t === ph) return t.slice(0, 80);
  if (t && t !== 'on' && t.length <= 24) return t.slice(0, 40);
  var chrome = __zeChromeName(el);
  if (chrome) return chrome;
  if (t && t !== 'on') return t.slice(0, 40);
  var lab = __zeAssocLabel(el);
  if (lab && lab !== el) {
    var lt = String(lab.innerText || lab.textContent || '').replace(/\\s+/g, ' ').trim();
    if (lt) return lt.slice(0, 40);
  }
  if (skipValue) {
    try {
      var sib = el.nextElementSibling;
      if (sib) {
        var st = String(sib.innerText || sib.textContent || '').replace(/\\s+/g, ' ').trim();
        if (st && st.length <= 40) return st;
      }
      var p = el.parentElement;
      if (p) {
        var pt = String(p.innerText || p.textContent || '').replace(/\\s+/g, ' ').trim();
        if (pt && pt.length <= 40) return pt;
      }
    } catch (e3) {}
  }
  return '';
}
function __zeVisible(el){
  if (__zePainted(el)) return true;
  var type = '';
  try { type = String(el.type || '').toLowerCase(); } catch (e) {}
  if (type !== 'checkbox' && type !== 'radio') return false;
  var lab = __zeAssocLabel(el);
  if (lab && __zePainted(lab)) return true;
  try {
    if (el.nextElementSibling && __zePainted(el.nextElementSibling)) return true;
    var p = el.parentElement;
    if (p && __zePainted(p) && String(p.innerText || '').replace(/\\s+/g, ' ').trim()) return true;
  } catch (e2) {}
  return false;
}
function __zeRole(el){
  if (__zeDisclosure(el)) return 'button';
  if (el.localName === 'select') return 'combobox';
  try {
    var role = String(el.getAttribute('role') || '').toLowerCase();
    if (role) return role;
  } catch (e) {}
  var tag = String(el.tagName || '').toLowerCase();
  if (tag === 'a') return 'link';
  if (tag === 'button') return 'button';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'input') {
    var type = String(el.type || 'text').toLowerCase();
    if (type === 'submit' || type === 'button' || type === 'image') return 'button';
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'search') return 'searchbox';
    if (type === 'hidden') return '';
    return 'textbox';
  }
  if (/^h[1-4]$/.test(tag)) return 'heading';
  return '';
}
function __zePath(el, maxDepth = 5){
  if (el.id) return '#' + __zeEsc(el.id);
  var parts = [];
  var n = el;
  while (n && n.nodeType === 1 && parts.length < maxDepth && n.tagName !== 'HTML') {
    var name = String(n.tagName || '').toLowerCase();
    if (n.id) { parts.unshift('#' + __zeEsc(n.id)); break; }
    var parent = n.parentElement;
    if (parent) {
      var same = 0;
      var idx = 0;
      var kids = parent.children;
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].tagName === n.tagName) {
          same += 1;
          if (kids[i] === n) idx = same;
        }
      }
      if (same > 1) name += ':nth-of-type(' + idx + ')';
    }
    parts.unshift(name);
    n = parent;
  }
  return parts.join('>');
}
function __zeLocator(el, role, name){
  if (__zeDisclosure(el) || el.localName === 'select') return { by: 'css', value: __zePath(el, Infinity) };
  if (role === 'checkbox' || role === 'radio') {
    if (name) return { by: 'label', value: name };
    if (el.id) return { by: 'css', value: '#' + __zeEsc(el.id) };
  }
  if ((role === 'textbox' || role === 'searchbox') && el) {
    var ph = '';
    try { ph = String(el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim(); } catch (ePh) { ph = ''; }
    var phCss = ph ? ph.split('"').join('') : '';
    if (el.id) return { by: 'css', value: '#' + __zeEsc(el.id), name: name || ph };
    if (__zeSearchName(el)) return { by: 'css', value: __zePath(el, Infinity), name };
    if (phCss) return { by: 'css', value: 'input[placeholder="' + phCss + '"],textarea[placeholder="' + phCss + '"]', name: name || ph };
  }
  if (el.id) return { by: 'css', value: '#' + __zeEsc(el.id) };
  if (role && name && (role === 'button' || role === 'tab' || role === 'link' || role === 'textbox' || role === 'searchbox' || role === 'heading' || role === 'treeitem' || role === 'menuitem' || role === 'listitem')) {
    return { by: 'role', value: role, name: name };
  }
  if (name) return { by: 'text', value: name, exact: true };
  return { by: 'css', value: __zePath(el) };
}
function __zeAssignNth(list, controls){
  // Ordinals count full labels in this frame. A same-named sibling with
  // its own locator (e.g. #featured) participates in role searches but has
  // a separate ordinal group. Pin the remaining nodes by path in that case.
  for (const [el, ref] of controls) {
    const loc = ref.locator;
    if (loc.by !== 'role' || !loc.name) continue;
    for (const peer of list) {
      if (peer === ref || peer.role !== ref.role || !peer.name.includes(loc.name)) continue;
      if (peer.name === loc.name && peer.locator.by !== 'role') {
        loc.by = 'css';
        loc.value = __zePath(el, Infinity);
        break;
      }
      loc.exact = true;
    }
  }
  var groups = {};
  for (var i = 0; i < list.length; i++) {
    var loc = list[i].locator || {};
    var key = [loc.by, loc.value, loc.name || '', loc.exact ? '1' : '0'].join('\\n');
    if (!groups[key]) groups[key] = [];
    groups[key].push(i);
  }
  for (var k in groups) {
    if (!Object.prototype.hasOwnProperty.call(groups, k) || groups[k].length < 2) continue;
    for (var n = 0; n < groups[k].length; n++) list[groups[k][n]].locator.nth = n + 1;
  }
}
function __zeTakeRefs(buckets){
  var limit = ${SNAPSHOT_LIMIT};
  var topCap = Math.floor(limit / 2);
  var chosen = [];
  var top = buckets.length ? buckets[0].refs : [];
  var topN = buckets.length <= 1 ? Math.min(top.length, limit) : Math.min(top.length, topCap, limit);
  for (var i = 0; i < topN; i++) chosen.push(top[i]);
  var rest = limit - chosen.length;
  var cursors = [];
  for (var c = 1; c < buckets.length; c++) cursors.push(0);
  var guard = 0;
  while (rest > 0 && guard < limit * 4) {
    var progressed = false;
    for (var k = 0; k < cursors.length && rest > 0; k++) {
      var bucketRefs = buckets[k + 1].refs;
      if (cursors[k] < bucketRefs.length) {
        chosen.push(bucketRefs[cursors[k]]);
        cursors[k] += 1;
        rest -= 1;
        progressed = true;
      }
    }
    if (!progressed) break;
    guard += 1;
  }
  for (var n = 0; n < chosen.length; n++) chosen[n].id = 'e' + (n + 1);
  return chosen;
}
function __zeScanFrame(win, path, controls, scope, roots){
  var doc = null;
  try { doc = win.document; } catch (e) { return []; }
  if (!doc) return [];
  var frameHint = '';
  try { frameHint = __zeFrameHint(win); } catch (eFrameHint) {}
  // Different cards may share the same last five levels of a DOM path.
  var seen = new WeakSet();
  var extraNames = new Set();
  var refs = [];
  for (const trigger of __zeMenuTriggers(doc, el => {
    if (!__zeExposed(el)) return null;
    seen.add(el);
    return { by: 'css', value: __zePath(el, Infinity) };
  })) {
    const { locator, name, role } = trigger;
    if (!locator) continue;
    if (path) locator.framePath = path;
    if (frameHint) locator.frame = frameHint;
    refs.push({ id: 'e' + (refs.length + 1), role, name, locator, framePath: path, frameLabel: frameHint });
  }
  var cap = ${SNAPSHOT_LIMIT};
  // A late-mounted dialog can sit behind hundreds of course links in DOM
  // order. Reserve a few refs for its visible sign-in method switches.
  if (doc.querySelector('iframe,input[type=password]')) {
    for (const tab of doc.querySelectorAll('li,[role=tab],button,[role=button]')) {
      if (refs.length >= 18) break;
      const method = String(tab.textContent || '').replace(/\\s+/g, '');
      if (!/^(?:手机号?|短信|账号|帐号|邮箱|邮件|密码|扫码|二维码|校园|统一身份认证|验证码)(?:登录|登陆)$/.test(method) ||
          seen.has(tab) || !__zePainted(tab) || tab.matches(':disabled,[aria-disabled=true]')) continue;
      const rect = tab.getBoundingClientRect();
      const hit = doc.elementFromPoint?.(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (!hit || !tab.contains(hit) || (tab.localName === 'li' && win.getComputedStyle(tab).cursor !== 'pointer')) continue;
      const locator = { by: 'css', value: __zePath(tab, Infinity) };
      if (path) locator.framePath = path;
      seen.add(tab);
      extraNames.add(method);
      refs.push({ id: 'e' + (refs.length + 1), role: 'tab', name: method, locator, framePath: path, frameLabel: frameHint });
    }
  }
  const panels = new WeakSet();
  const cards = __zeResultCards(doc, panels);
  var nodes = [];
  try {
    nodes = doc.querySelectorAll('a, button, input, select, textarea, label, details > summary, h1, h2, h3, h4, [role="tab"], [role="button"], [role="link"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="listitem"], [role="treeitem"], [contenteditable="true"], [title], [data-url], [data-id], [alt], img');
  } catch (e2) { return []; }
  for (var i = 0; i < nodes.length && refs.length < cap; i++) {
    var el = nodes[i];
    var tag = String(el.tagName || '').toLowerCase();
    // A titled iframe names a document, not a button in its parent.
    if (tag === 'iframe' || tag === 'frame' || !__zeExposed(el)) continue;
    if (scope.has(el) && !el.matches('[role="button"],[role="link"],[role="tab"],[onclick]')) continue;
    const card = cards.get(el);
    const search = __zeSearchName(el);
    const cover = search && __zeVisible(el) && __zeSearchCover(el);
    if (card || cover) {
      const target = cover || el;
      if (seen.has(target)) continue;
      const name = card ? card.name : '激活' + search;
      const value = __zePath(target, Infinity) + (card ? '[src=' + JSON.stringify(card.src) + ']' : '');
      const locator = { by: 'css', value };
      if (path) locator.framePath = path;
      if (frameHint) locator.frame = frameHint;
      const item = { id: 'e' + (refs.length + 1), role: 'button', name, locator, framePath: path, frameLabel: frameHint };
      refs.push(item);
      controls.set(target, item);
      seen.add(target);
      continue;
    }
    if ((tag === 'canvas' || tag === 'svg' || tag === 'img') && !el.matches('[onclick], [tabindex], [role="button"], [role="link"], [data-url]')) continue;
    var role = __zeRole(el);
    var inferredRole = false;
    var name = '';
    if (tag === 'label') {
      var forId = el.getAttribute('for') || '';
      var ctrl = forId ? doc.getElementById(forId) : el.querySelector('input[type="checkbox"], input[type="radio"]');
      var ctype = ctrl ? String(ctrl.type || '').toLowerCase() : '';
      if (!ctrl || !__zeExposed(ctrl) || (ctype !== 'checkbox' && ctype !== 'radio')) continue;
      if (seen.has(ctrl)) continue;
      if (!__zePainted(el) && !__zeVisible(ctrl)) continue;
      role = ctype;
      name = __zeLabel(el) || __zeLabel(ctrl);
      el = ctrl;
    } else {
      var chromeName = __zeChromeName(el);
      if (!__zeVisible(el)) continue;
      if (!role) {
        try { name = String(el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim(); } catch (eTitle) { name = ''; }
        name = __zeChromeWord(name) || chromeName || name;
        if (!name || name.length > 40) continue;
        role = tag === 'a' ? 'link' : (chromeName ? 'button' : 'listitem');
        inferredRole = true;
      } else {
        name = tag === 'select' ? __zeSelectName(el) : __zeLabel(el) || chromeName;
      }
    }
    if (!path && tag === 'input' && __zeCredentialField(el, 'login')) loginInput = true;
    if (!name && role !== 'textbox' && role !== 'searchbox') continue;
    if (seen.has(el)) continue;
    seen.add(el);
    var id = 'e' + (refs.length + 1);
    var locator = inferredRole ? { by: 'css', value: __zePath(el, Infinity) } : __zeLocator(el, role, name);
    if (inferredRole) {
      var labelAttr = el.getAttribute('aria-label') ? 'aria-label' : 'title';
      var attrLabel = el.getAttribute(labelAttr);
      if (attrLabel && attrLabel === name) locator.value += '[' + labelAttr + '=' + JSON.stringify(attrLabel) + ']';
    }
    if (path) locator.framePath = path;
    if (frameHint) locator.frame = frameHint;
    var checked = null;
    if (role === 'checkbox' || role === 'radio') {
      try { checked = !!el.checked; } catch (e3) { checked = null; }
    }
    var value = '';
    if (role === 'textbox' || role === 'searchbox') {
      try {
        var rawVal = String(el.value || '').replace(/\\s+/g, ' ').trim();
        value = __zeCredentialField(el, 'snapshot') ? (rawVal ? '已填写' : '') : rawVal.slice(0, 80);
      } catch (eVal) {}
    }
    var disabled = el.matches(':disabled') || !!el.closest('[aria-disabled="true"], [inert]');
    refs.push({ id: id, role: role, name: name || role, value: value, locator: locator, checked: checked, disabled: disabled, framePath: path, frameLabel: frameHint });
    if (tag === 'select') Object.assign(refs[refs.length - 1], __zeSelectInfo(el, optionBudget));
    // An ordinary view button can change a same-document panel. Form
    // controls, toggles, download links and explicit actions don't qualify.
    if (!path && !disabled && tag === 'button' && (role === 'button' || role === 'tab') &&
        !el.form && !el.closest('form, a, label, [role=form], [contenteditable]') &&
        !el.matches('[type=submit i],[type=reset i],[form],[formaction],[formmethod],[name],[value],[aria-pressed],[aria-haspopup],[aria-expanded],[data-action],[data-url],[popovertarget]') &&
        !el.querySelector('input,select,textarea,a,[contenteditable]') && name === __zeChromeWord(el.innerText || el.textContent)) {
      refs[refs.length - 1].viewOrigin = doc.defaultView.performance.timeOrigin;
      refs[refs.length - 1].viewPath = __zePath(el, Infinity);
    }
    if (__zeDisclosure(el)) {
      var disclosure = refs[refs.length - 1];
      disclosure.expanded = el.parentElement.open;
      var actions = 'a, label, button, input, select, textarea, [contenteditable], [role="button"], [role="link"], [onclick], [onmousedown], [onpointerdown]';
      if (!disabled && !el.hasAttribute('role') && !el.closest(actions) && !el.querySelector(actions + ', [role]')
          && !el.onclick && !el.onmousedown && !el.onpointerdown) {
        disclosure.disclosureDocument = doc.defaultView.performance.timeOrigin;
      }
    }
    else if (/^(true|false)$/.test(el.getAttribute('aria-expanded'))) refs[refs.length - 1].expanded = el.getAttribute('aria-expanded') === 'true';
    if (tag === 'a') {
      const target = String(el.target || '').toLowerCase();
      const link = refs[refs.length - 1];
      if (target === '_blank') link.opensTab = true;
      if (!path && !disabled && el.hasAttribute('href') && !el.hasAttribute('download') && !el.onclick
          && !el.hasAttribute('onclick') && el.origin === location.origin && /^https?:$/.test(el.protocol)
          && !el.username && !el.password && el.href.length <= 2048) {
        if (target === '_blank') link.popupUrl = el.href;
        else if ((target === '_self' || (!target && !doc.querySelector('base[target]'))) && role === 'link'
            && !el.closest('form, [onclick], [onmousedown], [onpointerdown], [contenteditable], [role="button"]')
            && !el.matches('[ping], [data-url], [aria-expanded], [aria-haspopup]')
            && !el.querySelector('button, input, select, textarea, [onclick], [role="button"]')
            && !el.onmousedown && !el.onpointerdown) link.linkUrl = el.href;
      }
    }
    controls.set(el, refs[refs.length - 1]);
  }
  try {
    var extra = doc.querySelectorAll('label, span, em, i, b, p, li, [data-url], [data-id], [class*="nav"], [class*="check"], [class*="Check"], [class*="auto"], [class*="remember"], [style*="cursor: pointer"]');
    for (var x = 0; x < extra.length && refs.length < ${SNAPSHOT_LIMIT}; x++) {
      var node = extra[x];
      if (scope.has(node) || __zeResultFragment(node, panels)) continue;
      if (node.closest('select') || node.closest('label')?.control?.localName === 'select') continue;
      var hook = String(node.getAttribute('data-url') || node.getAttribute('onclick') || node.getAttribute('href') || '');
      var chromeName = __zeChromeName(node);
      if (!__zePainted(node)) continue;
      // Some toggles render an empty check mark followed by a caption and
      // a nested tooltip. The tooltip is not the caption or the click target.
      var marks = node.querySelectorAll(':scope > span.check-input:empty:not([role],[aria-checked])');
      var mark = marks.length === 1 && __zePainted(marks[0]) && !node.closest('a,button,[contenteditable],[aria-disabled=true]')
        && !node.querySelector('input,button,a') ? marks[0] : null;
      var caption = mark ? Array.from(node.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').trim() : '';
      var extraName = chromeName || String(node.getAttribute('aria-label') || node.getAttribute('title') || caption || (node.shadowRoot ? '' : node.innerText || node.textContent || '')).replace(/\\s+/g, ' ').trim();
      extraName = __zeChromeWord(extraName) || extraName;
      if (!extraName || extraName.length < 2 || extraName.length > 24) continue;
      if (seen.has(node) || extraNames.has(extraName)) continue;
      var st = '';
      try { st = String((node.ownerDocument.defaultView || window).getComputedStyle(node).cursor || ''); } catch (e4) {}
      var cls = String(node.className || '');
      var looksCheck = !!mark || extraName === '下次自动登录' || extraName === '记住密码' || extraName === '自动登录' || /check|autoLogin|remember/i.test(cls);
      var looksBtn = !!chromeName || /^(登录|注册|提交|确定|下一步)$/.test(extraName);
      if (!looksCheck && !looksBtn && st !== 'pointer' && String(node.tagName || '') !== 'LABEL') continue;
      seen.add(node);
      extraNames.add(extraName);
      var extraChecked = false;
      if (looksCheck) {
        var near = node.querySelector ? node.querySelector('input[type="checkbox"]') : null;
        if (!near && node.closest) {
          var wrap = node.closest('.auto-lg-next, .auto-login, label, p');
          near = wrap ? wrap.querySelector('input[type="checkbox"], .check-input') : null;
        }
        try { extraChecked = !!(near && near.checked); } catch (e6) {}
        if (!extraChecked && /\\b(checked|active|on)\\b/i.test(cls + ' ' + String((node.parentElement && node.parentElement.className) || ''))) extraChecked = true;
      }
      if (mark) extraChecked = mark.classList.contains('checked-input');
      var extraLoc = mark ? { by: 'css', value: __zePath(mark, Infinity) + '.check-input:empty' } : { by: 'text', value: extraName, exact: true };
      if (path) extraLoc.framePath = path;
      if (frameHint) extraLoc.frame = frameHint;
      refs.push({
        id: 'e' + (refs.length + 1),
        role: looksCheck ? 'checkbox' : 'button',
        name: extraName,
        locator: extraLoc,
        checked: looksCheck ? extraChecked : null,
        framePath: path,
        frameLabel: frameHint,
      });
      controls.set(node, refs[refs.length - 1]);
    }
  } catch (e5) {}
  __zeAssignNth(refs, controls);
  // Keep normal role ordinals stable. Only the WebView2 host can resolve
  // these private bindings. Never offer a light-DOM fallback for them.
  if (__zeShadowControl && !sensitive && roots.length) {
    let budget = 600;
    for (const root of roots) {
      if (budget <= 0 || refs.length >= cap) break;
      for (const node of root.querySelectorAll('button, input, textarea, select, a[href], details > summary, [role]')) {
        if (--budget < 0 || refs.length >= cap) break;
        if (!__zePainted(node)) continue;
        const bound = __zeShadowControl(doc, node);
        if (!bound) continue;
        const { role, name, value } = bound;
        const locator = { by:'shadow', value, name };
        if (path) locator.framePath = path;
        const ref = { id:'e' + (refs.length + 1), role, name, locator, framePath:path, frameLabel:frameHint,
          disabled:node.matches(':disabled,[aria-disabled="true"]') };
        if (role === 'checkbox' || role === 'radio') ref.checked = !!node.checked;
        if (node.localName === 'select') Object.assign(ref, __zeSelectInfo(node, optionBudget));
        if (node.localName === 'a' && node.target === '_blank') ref.opensTab = true;
        refs.push(ref);
        controls.set(node, ref);
      }
    }
  }
  return refs;
}
// Rich-text editors put their entire bootstrap script in iframe.src. Keep
// the frame's identity, but never put inline payloads in a page observation.
function __zeFrameSrc(value){
  var src = String(value || '').trim();
  var scheme = /^(javascript|data):/i.exec(src);
  return scheme ? scheme[1].toLowerCase() + ':' : src;
}
// The text walk stops at controls and can exhaust its budget before reaching
// a sign-in widget. Check open component trees separately before suggesting
// screenshots. If the bounded scan is incomplete, withhold the suggestion.
function __zeSensitive(root, roots, depth = 0) {
  if (depth > 60) return true;
  if (root.querySelector('input[type="password"], input[autocomplete~="username" i], input[autocomplete~="one-time-code" i], input[autocomplete*="cc-" i], input[autocomplete*="password" i]')) return true;
  const walker = (root.ownerDocument || root).createTreeWalker(root, 1);
  for (let el; (el = walker.nextNode());) {
    if (--sensitiveBudget < 0) return true;
    if (el.shadowRoot?.nodeType === 11) {
      if (__zeShadowControl && roots.length < 128) roots.push(el.shadowRoot);
      if (__zeSensitive(el.shadowRoot, roots, depth + 1)) return true;
    }
  }
  return false;
}
function __zeWalkFrames(win, path, depth, buckets, frames){
  if (depth > 4 || frames.length >= 40) return;
  if (!__zeFrameShown(win)) return;
  var doc = null;
  try { doc = win.document; } catch (e) { return; }
  if (!doc) return;
  var hint = '';
  try { hint = __zeFrameHint(win); } catch (eHint) {}
  var controls = new Map();
  const roots = [];
  sensitive ||= __zeSensitive(doc, roots);
  if (sensitive && textBudget.search) {
    textBudget.search = false;
    textBudget.nodes = Math.min(600, textBudget.nodes);
    textBudget.chars = Math.min(7200, textBudget.chars);
  }
  var scope = new Map();
  if (!sensitive) {
    try {
      __zeScrollRegions(doc, path, regionBudget, (el, region) => {
        regions.push(region);
        scope.set(el, region.id);
      });
    } catch (eRegion) {}
  }
  buckets.push({ path: path, label: hint, refs: __zeScanFrame(win, path, controls, scope, roots) });
  if (textBudget.chars > 0 && textBudget.nodes > 0) {
    try { lines.push(...__zeSemanticText(doc, path, controls, textBudget, scope)); } catch (eText) {}
  }
  var list = [];
  try { list = doc.querySelectorAll('iframe, frame'); } catch (eList) { return; }
  for (var i = 0; i < list.length && frames.length < 40; i++) {
    var fe = list[i];
    var childPath = path ? (path + '/' + i) : String(i);
    var id = '', mid = '', name = '', srcAttr = '';
    try { id = fe.id || ''; } catch (eId) {}
    try { name = fe.name || __zeChromeName(fe); } catch (eName) {}
    try { mid = fe.getAttribute('mid') || fe.getAttribute('data-mid') || ''; } catch (eMid) {}
    try { srcAttr = __zeFrameSrc(fe.getAttribute('src')); } catch (eSrc) {}
    var label = mid || id || name || '';
    var shown = false;
    try { shown = __zePainted(fe); } catch (ePaint) {}
    if (!shown) {
      frames.push({ path: childPath, id: id, mid: mid, name: name, src: srcAttr, cross: false, hidden: true });
      continue;
    }
    var child = null, href = '', cross = false;
    try {
      child = fe.contentWindow;
      href = String((child && child.location && child.location.href) || '');
    } catch (eCross) { cross = true; }
    var src = __zeFrameSrc(href || srcAttr);
    if (!child || cross) {
      frames.push({ path: childPath, id: id, mid: mid, name: name, src: src || srcAttr, cross: true, hidden: false });
      continue;
    }
    var ready = 'loading', filled = false;
    try { ready = child.document.readyState; } catch (eReady) { ready = 'loading'; }
    var blank = !href || href === 'about:blank' || /^(?:about:|javascript:)/i.test(href);
    if (blank) {
      try { filled = !!(child.document && child.document.body && child.document.body.childElementCount); } catch (eFill) {}
    }
    if (ready === 'loading' || (blank && !filled)) continue;
    frames.push({ path: childPath, id: id, mid: mid, name: name, src: src, cross: false, hidden: false });
    __zeWalkFrames(child, childPath, depth + 1, buckets, frames);
  }
}
var buckets = [];
var iframes = [];
var lines = [];
var sensitive = false;
var loginInput = false;
var sensitiveBudget = 12000;
var regions = [], regionBudget = { left: 6, nodes: 2400 };
var optionBudget = { chars: 2400 };
var textBudget = { search: ${search}, chars: ${search ? 96000 : 7200}, nodes: ${search ? 3200 : 600}, graphics: 8, generated: 120, truncated: false, cardHeadings: new WeakMap() };
__zeWalkFrames(window, '', 0, buckets, iframes);
var refs = __zeTakeRefs(buckets);
// Keep the standalone evidence if the frame quota omitted its heading.
const kept = new Set(refs);
lines = lines.filter(line => {
  const heading = textBudget.cardHeadings.get(line);
  if (!kept.has(heading) || heading.context) return true;
  heading.cardText = line.text;
  return false;
});
var title = String(document.title || '');
if (title.indexOf('ZRRESULT:') === 0) title = '';
var bodyText = '';
try { bodyText = String((document.body && document.body.innerText) || ''); } catch (eBody) {}
var captcha = !!(document.querySelector('#ucode, .yzmInp, form[action*="processVerify"], img[src*="processVerify"]')
  || /请输入图片中的验证码|【\\s*9010\\s*】/.test(bodyText));
window.__ZE_SNAP_REFS__ = __zeShadowControl ? refs.filter(ref => ref.locator.by !== 'shadow') : refs;
var httpStatus, navigationStamp;
try {
  var navigation = window.performance.getEntriesByType('navigation')[0];
  // A resource or a previous route in a single-page app is not this document.
  if (navigation && navigation.name.split('#')[0] === location.href.split('#')[0]) {
    if (navigation.responseStatus === 403) httpStatus = 403;
    if (navigation.type === 'navigate' && navigation.redirectCount === 0 && navigation.responseStatus >= 200
        && navigation.responseStatus < 300) navigationStamp = window.performance.timeOrigin;
  }
} catch (ePerformance) {}
return { url: location.href, title: title, httpStatus: httpStatus, documentStamp: window.performance.timeOrigin, navigationStamp: navigationStamp, captcha: captcha, sensitive: sensitive, loginInput: loginInput, iframes: iframes, refs: refs, lines: lines, textTruncated: textBudget.truncated, regions: sensitive || captcha ? [] : regions };
})()`

export const SNAPSHOT_SCRIPT = snapshotScript(false)
export const SEARCH_SNAPSHOT_SCRIPT = snapshotScript(true)
export const windowsSnapshotScript = (search = false) => snapshotScript(search, true)

export type SnapFrameInfo = {
  path: string
  id: string
  mid: string
  name: string
  src: string
  cross?: boolean
  hidden?: boolean
}

export type SnapshotLine = { role: string; text: string; framePath: string; busy?: boolean; before?: number; region?: string }

// A literal reference in untrusted page text must not become a browser_find target.
const pageText = (text: string) => JSON.stringify(text).replace(/\[(?=(?:ref|frame|region)=)/gi, '\\u005b')

const refLine = (ref: PageRef & { cardText?: string }) => {
  // A passive card is one piece of evidence. Keep the heading in the
  // locator index but do not propose it as a clickable target.
  if (ref.role === 'heading' && ref.cardText) return '- item ' + pageText(ref.name + ' ' + ref.cardText)
  const name = ref.name ? ` ${pageText(ref.name)}` : ''
  const value = ref.value ? ` value=${pageText(ref.value)}` : ''
  const check = ref.checked == null ? '' : ref.checked ? ' [checked]' : ' [unchecked]'
  const disabled = ref.disabled ? ' [disabled]' : ''
  const expanded = ref.expanded == null ? '' : ` [expanded=${ref.expanded}]`
  const select = ref.nativeSelect
  const options = select ? ` [${select.multiple ? '多选' : '单选'}${ref.disabled ? '' : ' browser_select_option'}] options=[${select.options.map(pageText).join(',')}]${select.truncated ? ' [选项有省略]' : ''}` : ''
  const context = ref.context ? ` context=${pageText(ref.context)}` : ''
  return `- ${ref.role || 'generic'}${name} [ref=${ref.id}]${value}${options}${check}${disabled}${expanded}${context}${ref.opensTab ? ' [target=_blank]' : ''}`
}

const frameLabelOf = (frame: SnapFrameInfo) => frame.mid || frame.id || frame.name || frame.src || frame.path

export const formatAriaSnapshot = (refs: PageRef[], frames: SnapFrameInfo[] = [], content: SnapshotLine[] = [], regions: ScrollRegion[] = []) => {
  const groups = new Map<string, PageRef[]>()
  for (const ref of refs) {
    const key = ref.framePath || ''
    const list = groups.get(key) || []
    list.push(ref)
    groups.set(key, list)
  }
  const lines: string[] = []
  const emitted = new Set<string>()
  const emitGroup = (path: string, label: string) => {
    if (emitted.has(path)) return
    emitted.add(path)
    const list = groups.get(path) || []
    const blocks = content.filter(item => item.framePath === path)
    const scopes = regions.filter(region => region.framePath === path)
    if (!list.length && !path && !blocks.length && !scopes.length) return
    if (path) lines.push(`- iframe ${pageText(label || path)} [frame=${path}]`)
    const indent = path ? '  ' : ''
    const regionLine = (region: ScrollRegion) => indent + '- region ' +
      pageText(region.label || '滚动区') + ' [region=' + region.id + '] x=' + region.x + ' y=' + region.y +
      ' 纵向=' + region.top + '/' + region.max + ' browser_scroll(region, edge=end 或 amount)'
    let lastScope: string | undefined
    for (const scope of scopes) {
      if (!blocks.some(line => line.region === scope.id)) lines.push(regionLine(scope))
    }
    let index = 0
    for (let i = 0; i <= list.length; i++) {
      while (index < blocks.length && (i === list.length || (blocks[index].before ?? Infinity) <= i + 1)) {
        const block = blocks[index++]
        if (block.region !== lastScope) {
          const scope = scopes.find(region => region.id === block.region)
          if (scope) lines.push(regionLine(scope))
          else if (lastScope && scopes.length) lines.push(indent + '- /region')
          lastScope = scope?.id
        }
        lines.push(`${indent}- ${block.role} ${pageText(block.text)}${block.busy ? ' [busy]' : ''}`)
      }
      if (i < list.length) lines.push(indent + refLine(list[i]))
    }
  }
  emitGroup('', '')
  for (const frame of frames) {
    if (frame.hidden) continue
    if (frame.cross) {
      lines.push(`- iframe ${pageText(frameLabelOf(frame))} [frame=${frame.path}] cross-origin`)
      emitted.add(frame.path)
      continue
    }
    emitGroup(frame.path, frameLabelOf(frame))
  }
  for (const path of groups.keys()) {
    if (!emitted.has(path)) emitGroup(path, path)
  }
  return lines.join('\n')
}

const loginControls = [
  'input:not([type=hidden])', 'button', 'select', 'textarea', 'a[href]', 'label',
  'h1', 'h2', 'h3', '[role=button]', '[role=checkbox]', '[role=radio]', '[role=tab]',
  '[role=dialog]', '[role=alert]', '[role=status]', '[aria-live]',
  '[class*="message-error"]', '[class*="message-warning"]',
].join(',')

const loginRole = (tag: string, type: string) => {
  if (tag === 'input') {
    if (type === 'search') return 'searchbox'
    if (type === 'checkbox' || type === 'radio') return type
    return /^(?:submit|button|image|reset)$/.test(type) ? 'button' : 'textbox'
  }
  if (tag === 'textarea') return 'textbox'
  if (tag === 'select') return 'combobox'
  if (tag === 'a') return 'link'
  if (/^h[1-3]$/.test(tag)) return 'heading'
  return tag === 'button' ? 'button' : 'text'
}

async function readProtectedSnapshot(browserId: string, control?: { expectedEpoch: number }, checkFrame = false) {
  // Use the native top-document identity and the host's redacted query, never a page-supplied script.
  const state = await callProtocol(browserId, 'snapshot', {}, control)
  const main = Array.isArray(state.frames) ? state.frames.find(frame => asObject(frame).framePath === '') : undefined
  const document = documentRecord(main)
  const form = checkFrame || (Array.isArray(state.frames) && state.frames.length > 1)
    ? await readLoginFrame(browserId, control) : undefined
  if (form) {
    if (form.binding.root !== document.frameId || form.binding.topLoader !== document.loaderId) throw new Error('登录页面已变化')
    const refs = loginRefs(form)
    return {
      url: document.url, title: '', captcha: form.blocked === 'challenge', iframes: [], frames: [], framesCapped: false, refs,
      snapshot: [loginNotice(form), formatAriaSnapshot(refs)].filter(Boolean).join('\n'), protectedSnapshot: true,
    }
  }
  const host = new URL(document.url).hostname
  const refs: PageRef[] = []
  let captcha = false
  let loginInput = false
  const limit = 40
  for (let offset = 0; offset < 120; offset += limit) {
    const result = await callProtocol(browserId, 'website_document', {
      host, document, action: 'query', selector: loginControls, limit, offset,
    }, control)
    if (result.ok !== true || !Array.isArray(result.nodes)) throw new Error(String(result.error || '登录页脱敏快照读取失败'))
    for (const entry of result.nodes) {
      const row = asObject(entry)
      const attrs = asObject(row.attributes)
      if (!row.visible || typeof row.selector !== 'string' || !row.selector) continue
      const tag = String(row.tag || '')
      const type = String(attrs.type || '').toLowerCase()
      if (tag === 'input' && type === 'password' && !row.disabled && attrs['aria-disabled'] !== 'true') loginInput = true
      const role = String(attrs.role || loginRole(tag, type))
      const editable = /^(?:textbox|combobox|searchbox)$/.test(role)
      const name = String(attrs['aria-label'] || (editable ? attrs.placeholder || attrs.name : row.text)
        || attrs.title || attrs.alt || (type === 'password' ? '密码' : '')).replace(/\s+/g, ' ').trim().slice(0, 120)
      if (!name && !editable) continue
      captcha ||= /验证码|captcha|geetest/i.test(name)
      refs.push({
        id: `e${refs.length + 1}`, role, name: name || role,
        ...(editable && row.hasValue === true ? { value: '已填写' } : {}),
        ...(role === 'checkbox' || role === 'radio' ? { checked: row.checked === true || attrs['aria-checked'] === 'true' } : {}),
        ...(row.disabled === true || attrs['aria-disabled'] === 'true' ? { disabled: true } : {}),
        locator: { by: 'css', value: row.selector, name, frameId: document.frameId, loaderId: document.loaderId },
      })
    }
    if (result.truncated !== true) break
  }
  return { url: document.url, title: '', captcha, loginInput, iframes: [], frames: [], framesCapped: false, refs, snapshot: formatAriaSnapshot(refs), protectedSnapshot: true }
}

const isProtectedDocumentError = (error: unknown) =>
  String(error instanceof Error ? error.message : error).includes('当前登录文档已填写敏感凭据')

export const readPageSnapshot = async (browserId: string, options: {
  gen?: number
  search?: boolean
  shadowControls?: boolean
  controlEpoch?: number
  frameQuery?: { frame?: string; maxFrames: number }
} = {}) => {
  const generation = options.gen ?? beginPageSnap(browserId)
  const control = options.controlEpoch == null ? undefined : { expectedEpoch: options.controlEpoch }
  let raw: Record<string, unknown>
  try {
    const script = options.shadowControls ? windowsSnapshotScript(options.search)
      : options.search ? SEARCH_SNAPSHOT_SCRIPT : SNAPSHOT_SCRIPT
    raw = asObject(await evalBrowserView(browserId, script, control))
  } catch (error) {
    if (!isProtectedDocumentError(error)) throw error
    const page = await readProtectedSnapshot(browserId, control, Boolean(options.frameQuery))
    if (!rememberPageSnap(browserId, page, generation)) {
      return { ...page, refs: [], snapshot: '', error: '页面快照已过期，请重新读取。' }
    }
    rememberPageRefs(browserId, page.refs)
    return page
  }
  const sourceRows = new Map<string, { key: string; text: string }>()
  const refs: PageRef[] = (Array.isArray(raw.refs) ? raw.refs : []).map((item, index) => {
    const row = asObject(item)
    const locator = asObject(row.locator)
    const select = asObject(row.nativeSelect)
    const ref = {
      id: String(row.id || `e${index + 1}`),
      role: String(row.role || ''),
      name: String(row.name || ''),
      ...(row.value ? { value: String(row.value) } : {}),
      ...(row.disabled === true ? { disabled: true } : {}),
      ...(typeof row.expanded === 'boolean' ? { expanded: row.expanded } : {}),
      ...(row.role === 'combobox' && Array.isArray(select.options) ? { nativeSelect: {
        multiple: select.multiple === true,
        options: select.options.slice(0, 16).filter((name): name is string => typeof name === 'string' && name.length <= 80),
        ...(select.truncated === true ? { truncated: true } : {}),
      } } : {}),
      ...(row.opensTab === true ? { opensTab: true } : {}),
      ...(row.context ? { context: String(row.context).slice(0, 120) } : {}),
      ...(row.role === 'heading' && typeof row.cardText === 'string' ? { cardText: row.cardText.slice(0, 120) } : {}),
      ...(row.framePath ? { framePath: String(row.framePath) } : {}),
      ...(row.role === 'checkbox' || row.role === 'radio' ? { checked: Boolean(row.checked) } : {}),
      locator: {
        by: (String(locator.by || 'text') as PageRef['locator']['by']),
        value: String(locator.value || row.name || ''),
        name: locator.name ? String(locator.name) : undefined,
        exact: Boolean(locator.exact),
        nth: Number(locator.nth) > 0 ? Number(locator.nth) : undefined,
        frame: locator.frame ? String(locator.frame) : undefined,
        framePath: locator.framePath ? String(locator.framePath) : (row.framePath ? String(row.framePath) : undefined),
        role: String(row.role || ''),
      },
    } satisfies PageRef
    if (ref.context && typeof row.rowIndex === 'number' && Number.isSafeInteger(row.rowIndex) && row.rowIndex > 0) {
      sourceRows.set(ref.id, { key: (ref.framePath || '') + ':' + row.rowIndex, text: ref.context })
    }
    if ((ref.role === 'button' || ref.role === 'tab') && !ref.disabled && !ref.framePath &&
      typeof row.viewOrigin === 'number' && row.viewOrigin > 0 && Number.isFinite(row.viewOrigin) &&
      typeof row.viewPath === 'string' && row.viewPath.length > 0 && row.viewPath.length <= 800) {
      viewSwitches.set(ref, { origin: row.viewOrigin, path: row.viewPath })
    }
    if (ref.role === 'link' && ref.opensTab && !ref.disabled && !ref.framePath && typeof row.popupUrl === 'string') {
      popupDestinations.set(ref, row.popupUrl)
    }
    if (ref.role === 'link' && !ref.opensTab && !ref.disabled && !ref.framePath && typeof row.linkUrl === 'string') {
      linkDestinations.set(ref, row.linkUrl)
    }
    if (ref.role === 'button' && !ref.disabled && typeof ref.expanded === 'boolean' && ref.locator.by === 'css'
      && typeof row.disclosureDocument === 'number' && Number.isFinite(row.disclosureDocument) && row.disclosureDocument > 0) {
      disclosureDocuments.set(ref, { origin: row.disclosureDocument, hasBody: row.disclosureBody === true })
    }
    return ref
  }).filter((item) => item.locator.value)
  const iframes = (Array.isArray(raw.iframes) ? raw.iframes : []).map((item) => {
    const row = asObject(item)
    return {
      path: String(row.path || ''),
      id: String(row.id || ''),
      mid: String(row.mid || ''),
      name: String(row.name || ''),
      src: String(row.src || ''),
      cross: Boolean(row.cross),
      hidden: Boolean(row.hidden),
    }
  }).filter((item) => item.src || item.path)
  // DOM paths and HTML ids are hints only. Ask the host for actual CDP document
  // identities before publishing this snapshot or updating its reference cache.
  const identities = options.frameQuery && options.frameQuery.maxFrames > 0 && iframes.length
    ? await callProtocol(browserId, 'frame_identities', { ...options.frameQuery, url: String(raw.url || '') }, control)
    : null
  const frames = (Array.isArray(identities?.frames) ? identities.frames : []).map(item => {
    const row = asObject(item)
    return { ...documentRecord(row), framePath: String(row.framePath || ''), name: String(row.name || '') }
  })
  const login = identities && iframes.some(frame => frame.cross && !frame.hidden) &&
    (raw.sensitive || refs.some(ref => /登录|sign in|log in/i.test(ref.name)))
    ? await readLoginFrame(browserId, control).catch(() => undefined) : undefined
  const activeLogin = login && frames.some(f => f.frameId === login.binding.frameId && f.loaderId === login.binding.loaderId)
    ? login : undefined
  const fields = activeLogin ? loginRefs(activeLogin) : []
  const regions = activeLogin || raw.sensitive || raw.captcha || raw.httpStatus ? [] : snapshotRegions(raw.regions)
  const rows = Array.isArray(raw.lines) ? raw.lines : []
  const maxLines = options.search && !raw.sensitive ? 1600 : 300
  const textTruncated = raw.textTruncated === true || rows.length > maxLines
  const content = rows.slice(0, maxLines).map(item => {
    const row = asObject(item)
    const role = String(row.role || '')
    return {
      role: /^(row|item|status|graphic)$/.test(role) ? role : 'text',
      text: String(row.text || '').slice(0, 240),
      framePath: String(row.framePath || ''),
      busy: row.busy === true,
      region: typeof row.region === 'string' ? row.region : undefined,
      before: Number(row.before) > 0 ? Number(row.before) : undefined,
    }
  })
  const page = {
    url: String(raw.url || ''),
    title: String(raw.title || ''),
    ...(raw.httpStatus === 403 ? { httpStatus: 403 as const } : {}),
    captcha: Boolean(raw.captcha) || activeLogin?.blocked === 'challenge',
    loginInput: raw.loginInput === true,
    iframes,
    frames,
    framesCapped: identities?.framesCapped === true,
    refs: fields.length ? [...fields, ...refs] : refs,
    snapshot: [activeLogin && (loginNotice(activeLogin) || '内嵌登录表单，先核对登录方式，再用 browser_request_credentials。'),
      formatAriaSnapshot(fields), formatAriaSnapshot(refs, iframes, content, regions)].filter(Boolean).join('\n') +
      (textTruncated ? '\n部分正文已省略，用 browser_find 按关键词查找。' : ''),
    ...(content.some(item => item.busy) ? { busy: true } : {}),
  }
  if (!rememberPageSnap(browserId, {
    ...page, sourceRows, scrollRegions: regions, textTruncated, searchExpanded: options.search, sensitive: raw.sensitive === true || Boolean(activeLogin), hasGraphics: content.some(item => item.role === 'graphic'),
    ...(typeof raw.documentStamp === 'number' && Number.isFinite(raw.documentStamp) && raw.documentStamp > 0
      ? { documentStamp: raw.documentStamp } : {}),
    ...(typeof raw.navigationStamp === 'number' && Number.isFinite(raw.navigationStamp) && raw.navigationStamp > 0
      ? { navigationStamp: raw.navigationStamp } : {}),
  }, generation)) {
    return { ...page, refs: [], frames: [], snapshot: '', error: '页面快照已过期，请重新读取。' }
  }
  rememberPageRefs(browserId, page.refs)
  return page
}
