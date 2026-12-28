// A screenshot only covers the current viewport. Avoid recommending it for
// icons, tracking pixels, decorative photos or charts further down the page.
function __zeGraphicLabel(el) {
  const label = (el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || '')
    .replace(/\s+/g, ' ').trim().slice(0, 80);
  if (el.localName !== 'canvas' && !/图表|统计|曲线|柱状|饼图|折线|趋势|走势图|看板|示意图|chart|plot|graph|diagram/i.test(label)) return '';
  if (!__zePainted(el)) return '';
  const box = el.getBoundingClientRect();
  let win = el.ownerDocument.defaultView;
  let left = Math.max(box.left, 0), top = Math.max(box.top, 0);
  let right = Math.min(box.right, win.innerWidth), bottom = Math.min(box.bottom, win.innerHeight);
  // A same-origin frame may be visible in its own viewport but off screen
  // in the actual screenshot. Intersect with every parent viewport.
  while (win.frameElement) {
    const frame = win.frameElement;
    const rect = frame.getBoundingClientRect();
    const x = rect.left + frame.clientLeft, y = rect.top + frame.clientTop;
    win = frame.ownerDocument.defaultView;
    left = Math.max(x + left, 0);
    top = Math.max(y + top, 0);
    right = Math.min(x + right, rect.right, win.innerWidth);
    bottom = Math.min(y + bottom, rect.bottom, win.innerHeight);
  }
  const width = right - left, height = bottom - top;
  const singleLine = el.localName === 'canvas' && height >= 40 && height >= box.height * 0.9;
  return width >= 120 && (height >= 72 || singleLine) && width * height >= 16000 ? label || '画布' : '';
}

// A generated label may be the only visible content of an otherwise empty
// element. Only accept a quoted literal, never URLs, counters or CSS code.
function __zeGeneratedLabel(el, pseudo) {
  const style = el.ownerDocument.defaultView.getComputedStyle(el, pseudo);
  const content = style.content;
  if (!content || content.length > 512 || content[0] !== '"' || style.display === 'none' ||
      style.visibility !== 'visible' || Number(style.opacity || 1) === 0 || style.fontSize === '0px') return '';
  try {
    const label = JSON.parse(content).replace(/\s+/g, ' ').trim();
    return /[\p{L}\p{N}]/u.test(label) ? label : '';
  } catch { return ''; }
}

// Static evidence never creates a ref or changes the locator or approval name.
// Walk once in reading order. Split ordinary text at controls and block boundaries,
// but keep table/list rows together to distinguish repeated link names.
function __zeSemanticText(doc, path, controls, budget, regions) {
  const rows = 'tr, [role="row"], li, [role="listitem"], article, [role="article"]';
  // Flattening a dated table into an unlabeled row loses the difference
  // between publication, start and due dates. Retain short, visible column
  // labels only inside the same simple table, without a second DOM walk.
  const columns = new WeakMap();
  function tableRow(root) {
    const table = root.closest('table,[role="grid"],[role="table"],[role="treegrid"]');
    if (!table) return;
    const count = root.childElementCount;
    if (!count || count > 32) { columns.delete(table); return; }
    const cells = Array.from(root.children);
    const heading = cells.every(el => el.matches('th:not([scope="row"]),[role="columnheader"]'));
    if (!heading && !columns.has(table)) return;
    if (cells.some((el, i) => !el.matches('td,th,[role="cell"],[role="gridcell"],[role="columnheader"],[role="rowheader"]') ||
        el.matches('[rowspan]:not([rowspan="1"]),[colspan]:not([colspan="1"]),[aria-colspan],[aria-rowspan],[headers]') ||
        (el.hasAttribute('aria-colindex') && Number(el.getAttribute('aria-colindex')) !== i + 1))) {
      columns.delete(table);
      return;
    }
    const values = cells.map(() => '');
    return {
      append(part, node) {
        let el = node.nodeType === 1 ? node : node.parentElement;
        while (el && el.parentElement !== root) el = el.parentElement;
        const index = cells.indexOf(el);
        if (index >= 0) values[index] += (values[index] ? ' ' : '') + part;
      },
      label(text) {
        if (heading) columns.delete(table);
        if (text.length > 240 || text.includes('|') || values.filter(Boolean).join(' ') !== text) return text;
        if (heading) {
          if (values.every(value => value.length <= 28) &&
              values.some(value => /截止|到期|提交期限|\b(?:due|deadline)\b/i.test(value))) columns.set(table, values);
          return text;
        }
        const headers = columns.get(table);
        if (!headers || headers.length !== count) return text;
        const labelled = values.map((value, i) => value && headers[i] ? headers[i] + '：' + value : value).filter(Boolean).join(' | ');
        return labelled.length <= 240 ? labelled : text;
      },
    };
  }
  const cards = new WeakMap();
  function isRow(el) {
    if (!el) return false;
    if (!el.matches('article, [role="article"]')) return true;
    if (!cards.has(el)) cards.set(el, !el.querySelector('h1,h2,h3,h4,article,section,table,ul,ol,p ~ p,details,dl,[role="article"],[role="list"]'));
    return cards.get(el);
  }
  const status = '[role="status"], [role="alert"], [aria-live]:not([aria-live="off"]), [aria-busy="true"]';
  const blocks = 'address, article, aside, blockquote, br, caption, dd, details, div, dl, dt, fieldset, figcaption, figure, footer, header, main, nav, output, p, pre, section, summary, table, [role="main"], [role="region"]';
  const skip = 'script, style, template, noscript, canvas, svg, audio, video, iframe, object, input, select, option, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  const targets = new Map();
  const titles = new WeakMap();
  for (const [el, ref] of controls) {
    const row = el.closest(rows);
    if (!isRow(row)) {
      // A single heading may introduce a short record. A second heading or
      // any other control keeps the original, separate lines.
      if (row) titles.set(row, !titles.has(row) && el === row.firstElementChild &&
        ref.role === 'heading' && ref.name && !ref.disabled && !row.shadowRoot &&
        !el.closest('a, button, summary, [tabindex], [onclick], [onmousedown], [onpointerdown], [aria-expanded], [role="button"], [role="link"]') &&
        !el.onclick && !row.onclick && doc.defaultView.getComputedStyle(el).cursor !== 'pointer' ? ref : null);
      continue;
    }
    if (row === el) continue;
    if (!targets.has(row)) targets.set(row, []);
    targets.get(row).push(ref);
  }

  const lines = [];
  const pseudo = doc.defaultView.CSS?.supports?.('content', '"label"');
  const anchors = Array.from(controls).filter(([, ref]) => ref.locator?.by !== 'shadow');
  let cursor = 0;
  // Only browser_find requests the extended walk. Its output stays in the
  // browser cache. Both passes use the same visibility and control rules.
  const rowLimit = budget.search ? 1600 : 100;
  const visitLimit = budget.search ? 32000 : 5000;
  let remaining = Math.min(budget.search ? 96000 : 4800, budget.chars);
  let visits = 0;
  function full() {
    return remaining < 1 || lines.length >= rowLimit || visits >= visitLimit || budget.nodes <= 0;
  }
  function charge(n) {
    remaining -= n;
    budget.chars -= n;
  }
  let term, rowIndex = 0;
  function emit(el, role, text, busy, root) {
    if (!text && !busy) return;
    if (full()) { budget.truncated = true; return; }
    const linked = targets.get(el);
    if (linked && !busy && text.length <= 120) {
      // Buttons within one row share its visible context. Equal text in
      // two real rows is still two entries. Never expose the DOM locator.
      const index = role === 'item' || role === 'row' ? ++rowIndex : 0;
      for (const ref of linked) {
        if (text === ref.name) continue;
        if (remaining < text.length) { budget.truncated = true; break; }
        ref.context = text;
        if (index) ref.rowIndex = index;
        charge(text.length);
      }
      return;
    }
    // Keep reading order relative to light DOM controls. Across shadow
    // boundaries the browser's compareDocumentPosition order is arbitrary.
    let position = el;
    for (let tree = position.getRootNode(); tree.nodeType === 11 && tree.host; tree = position.getRootNode()) {
      position = tree.host;
    }
    while (cursor < anchors.length && !(position.compareDocumentPosition(anchors[cursor][0]) & 4)) cursor++;
    const before = cursor < anchors.length ? Number(anchors[cursor][1].id.slice(1)) : undefined;
    // Content elsewhere on a live page cannot attest to this expansion.
    if (text && !busy && role !== 'status') {
      const details = (el.nodeType === 1 ? el : el.parentElement)?.closest('details[open]');
      const disclosure = details && controls.get(details.querySelector(':scope > summary'));
      if (disclosure?.disclosureDocument) disclosure.disclosureBody = true;
    }
    // Keep a short, adjacent dt/dd pair together even when the model sees
    // only a clipped snapshot. Never join across an action or a different list.
    const last = lines[lines.length - 1];
    if (term && root.localName === 'dd' && root.previousElementSibling === term &&
        last.before === before && !busy && role === 'text' && last.text.length + text.length < 240) {
      last.text += '：' + text;
      charge(text.length + 1);
      term = undefined;
      return;
    }
    term = root.localName === 'dt' && !busy && role === 'text' ? root : undefined;
    const line = { role, text, framePath: path, busy, before };
    if (regions?.size) {
      for (let node = position; node; node = node.parentElement) {
        if (regions.has(node)) { line.region = regions.get(node); break; }
      }
    }
    lines.push(line);
    charge(text.length + 16);
  }

  function group(root, row, state, level) {
    const start = lines.length;
    let text = '';
    let anchor;
    let busy = root.getAttribute('aria-busy') === 'true';
    const role = state ? 'status' : row ? (root.matches('tr, [role="row"]') ? 'row' : 'item') : 'text';
    const cells = role === 'row' ? tableRow(root) : undefined;
    function flush() {
      emit(row ? root : anchor || root, role, cells ? cells.label(text) : text, busy, root);
      text = '';
      anchor = undefined;
      busy = false;
    }
    function append(part, node) {
      if (!part) return;
      if (!anchor) anchor = node;
      cells?.append(part, node);
      text += (text ? ' ' : '') + part;
      while (text.length > 240) {
        if (row) { text = text.slice(0, 239) + '…'; budget.truncated = true; break; }
        const rest = text.slice(240);
        text = text.slice(0, 240);
        flush();
        anchor = node;
        text = rest;
      }
    }
    function walk(el, depth) {
      if (depth > 60) { budget.truncated = true; return; }
      const generated = pseudo && budget.generated > 0 && !el.childElementCount &&
        el.matches('div, span, p, output, td, dd, li, [class], [id]') && __zePainted(el);
      if (generated) {
        budget.generated--;
        append(__zeGeneratedLabel(el, '::before'), el);
      }
      // Follow the rendered tree exactly once, including slot fallbacks.
      // Only use controls actually bound by the snapshot backend.
      const assigned = el.localName === 'slot' && el.assignedNodes?.();
      const children = assigned?.length ? assigned : (el.shadowRoot?.nodeType === 11 ? el.shadowRoot : el).childNodes;
      for (const n of children) {
        if (full()) { budget.truncated = true; return; }
        visits++;
        if (n.nodeType === 3) {
          if (el.localName === 'details' && !el.open) continue;
          const part = n.data.slice(0, 4800).replace(/\s+/g, ' ').trim();
          if (!part) continue;
          if (!__zePainted(el)) {
            // Slots normally have display:contents and no box of their own.
            if (el.localName !== 'slot') continue;
            const range = doc.createRange();
            range.selectNodeContents(n);
            if (!range.getClientRects?.().length) continue;
          }
          if (n.data.length > 4800) budget.truncated = true;
          append(part, n);
        } else if (n.nodeType === 1) {
          if (budget.graphics > 0 && n.matches('canvas, svg, img, [role="img"]')) {
            const label = __zeGraphicLabel(n);
            if (label) {
              if (!row) flush();
              emit(n, 'graphic', label, false, n);
              budget.graphics--;
            }
          }
          if (controls.has(n)) {
            if (!row) flush();
            // The 40-character locator label may end in the middle of a
            // visible timestamp. Keep the complete date as row context only.
            const ref = controls.get(n);
            if (ref.name?.length === 40 && (ref.role === 'button' || ref.role === 'link') &&
                !n.matches(skip) && !n.querySelector(skip) && !n.shadowRoot && __zePainted(n)) {
              const label = String(n.innerText ?? (n.childElementCount ? '' : n.textContent)).replace(/\s+/g, ' ').trim();
              if (label.startsWith(ref.name) && label.length > ref.name.length) {
                const stamp = /\d{4}[年./-]\d{1,2}[月./-]\d{1,2}日?(?:[ T]\d{1,2}[:：]\d{2})?/.exec(label.slice(0, 80));
                if (stamp && stamp.index < ref.name.length && stamp.index + stamp[0].length > ref.name.length) {
                  const context = label.slice(0, stamp.index + stamp[0].length);
                  if (context.length <= remaining) { ref.context = context; charge(context.length); }
                  else budget.truncated = true;
                }
              }
            }
            if (n.assignedSlot) {
              const index = anchors.findIndex(([node]) => node === n);
              cursor = Math.max(cursor, index + 1);
            }
            if (n.shadowRoot?.nodeType !== 11) continue;
          }
          if (n.matches(skip) || !__zeExposed(n) || !__zeStyled(n)) continue;
          const nestedRow = n.matches(rows) && isRow(n);
          const live = n.matches(status);
          if (nestedRow || (!row && (live || n.matches(blocks)))) {
            if (!row) flush();
            group(n, nestedRow, live || state, depth + 1);
          } else {
            walk(n, depth + 1);
          }
        }
      }
      if (generated) append(__zeGeneratedLabel(el, '::after'), el);
    }
    walk(root, level);
    flush();
    const title = titles.get(root);
    if (title && !state && !budget.truncated && lines.length === start + 1) {
      const line = lines[start];
      if (line.role === 'text' && !line.busy && !line.region && line.text.length <= 120 &&
          (!line.before || line.before > Number(title.id.slice(1)))) {
        budget.cardHeadings.set(line, title);
      }
    }
    budget.nodes--;
  }
  if (doc.body && !doc.body.matches(skip) && __zeExposed(doc.body) && __zeStyled(doc.body)) {
    group(doc.body, false, doc.body.matches(status), 0);
  }
  return lines;
}
