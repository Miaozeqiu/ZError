// Expose visible labels, never the underlying option IDs. Selecting by full
// label uses the same action and permission checks as an explicit value.
function __zeSelectName(el) {
  const doc = el.ownerDocument;
  const labelled = (el.getAttribute('aria-labelledby') || '').trim().split(/\s+/).slice(0, 4);
  const labels = labelled.map(id => id && doc.getElementById(id)).filter(Boolean);
  if (!labels.length && el.labels?.length) labels.push(el.labels[0]);
  let label = '';
  for (const root of labels) {
    const it = doc.createTreeWalker(root, 4);
    for (let i = 0, node; i < 64 && label.length < 64 && (node = it.nextNode()); i++) {
      const owner = node.parentElement;
      if (owner.closest('option, select, textarea, script, style') || !__zePainted(owner)) continue;
      label += ' ' + node.data.slice(0, 64);
    }
  }
  return (el.getAttribute('aria-label') || label.trim() || el.title || el.name || '下拉框')
    .replace(/\s+/g, ' ').trim().slice(0, 64);
}

function __zeSelectInfo(el, budget) {
  const options = [];
  let left = Math.min(400, budget.chars);
  let i = 0;
  const visible = opt => __zeExposed(opt) && __zeStyled(opt);
  // No rect check for options: the menu is closed in a normal snapshot.
  for (; i < el.options.length && i < 128 && options.length < 16 && left > 0; i++) {
    const opt = el.options[i];
    if (opt.disabled || opt.closest('optgroup[disabled]') || !visible(opt)) continue;
    const label = opt.label.trim();
    if (!label) continue;
    if (label.length > 80 || label.length > left) break;
    options.push(label);
    left -= label.length + 2;
    budget.chars -= label.length + 2;
  }
  const selected = [];
  for (let j = 0; j < Math.min(16, el.selectedOptions.length); j++) {
    const opt = el.selectedOptions[j];
    if (visible(opt)) selected.push(opt.label.trim().slice(0, 80));
  }
  return {
    value: selected.join('、').slice(0, 120),
    nativeSelect: { multiple: el.multiple, options, ...(i < el.options.length ? { truncated: true } : {}) },
  };
}
