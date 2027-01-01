// Recognise only a local, non-interactive decoration over a search field.
// Offer the covering element as an explicit click. Never pass a click or text
// through an unrelated overlay, and never assume that clicking focused it.
function __zeSearchName(el) {
  if (el.localName !== 'input' || !['text', 'search'].includes(el.type) || __zeCredentialField(el, 'snapshot')) return '';
  const label = el.getAttribute('aria-label')?.trim() || '';
  if (el.type !== 'search' && !/搜索|搜寻|查找|检索|\bsearch\b/i.test(label)) return '';
  return label.slice(0, 60) || '搜索框';
}

function __zeSearchCover(input) {
  const doc = input.ownerDocument;
  if (!doc.elementsFromPoint || input.value || input.readOnly || input.disabled ||
      input.matches('[data-zerror-private]') || input.closest('form')?.querySelector('input[type=password]')) return;
  const r = input.getBoundingClientRect();
  const stack = doc.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const index = stack.indexOf(input);
  if (index < 1 || index > 4) return;
  const cover = stack[index - 1];
  const container = cover.parentElement;
  if (!container || (container !== input.parentElement && container !== input.parentElement?.parentElement) ||
      container.querySelectorAll('input,textarea,select').length !== 1 ||
      !stack.slice(0, index).every(e => cover.contains(e) && e.matches('span,div,em,b,i')) ||
      !__zePainted(cover)) return;
  const sensitive = 'a,button,form,input,label,select,textarea,img,iframe,video,canvas,foreignObject,[role],[contenteditable],[tabindex],[inert]';
  if (cover.matches(sensitive) || cover.querySelector(sensitive) || cover.closest('a,button,[role=button],[role=dialog]')) return;
  // A rolling keyword may have a small decorative icon next to the text.
  // It must not be the hit target or have its own action.
  for (const icon of cover.querySelectorAll('svg')) {
    const box = icon.getBoundingClientRect();
    if (box.width > 24 || box.height > 24 || icon.onclick || icon.querySelector('[onclick],[onpointerdown]')) return;
  }
  const rect = cover.getBoundingClientRect();
  if (rect.width > r.width * 2 || rect.height > r.height * 2 || rect.width < r.width / 2 ||
      !cover.contains(doc.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) return;
  const text = (cover.innerText || cover.textContent || '').trim();
  if (text.length > 50 || /支付|提交|购买|登录|注册|报名|删除|同意|订阅|确认|验证|下单|buy|submit|sign.in/i.test(text)) return;
  return cover;
}

// JS lists often put the click handler on the card and independent links
// on each byline. Use the cover as the click surface, never the byline.
// Pin it to the observed image so that reordered cards cannot silently
// redirect a stale positional selector to a different result.
function __zeResultCards(doc, panels) {
  const cards = new Map();
  const avoid = 'a,button,form,input,select,textarea,label,video,audio,iframe,[contenteditable],[role=button],[role=link],[role=dialog],[aria-disabled=true]';
  for (let i = 0; i < Math.min(doc.images.length, 320) && cards.size < 40; i++) {
    const image = doc.images[i];
    const src = image.getAttribute('src');
    if (!src || src.length > 340 || /^(?:data:|blob:|javascript:)|[\r\n]/i.test(src) ||
        image.onclick || image.closest(avoid)) continue;
    let card = image.parentElement;
    for (let d = 0; d < 3 && card; d++, card = card.parentElement) {
      if (card.matches('div,article,li,section') && card.children.length > 1 &&
          doc.defaultView.getComputedStyle(card).cursor === 'pointer') panels.add(card);
      if (!card.onclick) continue;
      if (!card.matches('div,article,li,section') || card.matches('[role],[tabindex],[onpointerdown],[onmousedown]') ||
          card.querySelector('input,button,select,textarea,form,video,iframe,[contenteditable],[role=button]') ||
          card.querySelectorAll('img').length !== 1 || !__zePainted(image) || !__zePainted(card) ||
          doc.defaultView.getComputedStyle(card).cursor !== 'pointer') break;
      const r = image.getBoundingClientRect();
      if (r.width < 64 || r.height < 40) break;
      const body = (card.innerText || card.textContent || '').trim();
      const parts = body.split(/\n+/).map(s => s.replace(/\s+/g,' ').trim()).filter(Boolean);
      if (!body || body.length > 1200 || parts.length < 2 ||
          /(?:立即|确认|直接|点击)?(?:购买|付款|支付|下单|删除|报名|加入课程|提交|发布|领取|播放|订阅|选课)|\b(?:buy|pay|delete|submit|enroll|play|subscribe)\b/i.test(body)) break;
      const name = parts.slice(0, 5).filter(s => s.length <= 64).join(' · ').slice(0, 105);
      if (name) cards.set(image, { name, src });
      break;
    }
  }
  return cards;
}

function __zeResultFragment(node, panels) {
  if (!node.matches('span,em,b,i') || node.onclick || node.matches('[role],[tabindex],[data-url],[title],[aria-label]')) return false;
  let parent = node.parentElement;
  for (let d = 0; d < 6 && parent; d++, parent = parent.parentElement) {
    if (panels.has(parent)) return true;
  }
  return false;
}
