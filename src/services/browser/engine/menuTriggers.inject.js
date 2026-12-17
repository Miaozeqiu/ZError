function __zeMenuTriggers(doc, locatorOf) {
  const selector = '[aria-haspopup="menu"], [aria-haspopup="true"], [data-menu-trigger], [data-dropdown-trigger], .ant-dropdown-trigger';
  const avatarClass = /(?:^|[^a-z0-9])(?:avatar(?:img|image)?|useravatar|profilepicture)(?:$|[^a-z0-9])/i;
  const account = [];
  const other = [];
  for (const el of doc.querySelectorAll(selector)) {
    if (account.length >= 12) break;
    if (el.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]') || el.matches(':disabled')) continue;
    const rect = el.getBoundingClientRect();
    const style = doc.defaultView.getComputedStyle(el);
    if (rect.width < 2 || rect.height < 2 || style.visibility !== 'visible' || Number(style.opacity || 1) === 0 || style.pointerEvents === 'none') continue;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;

    const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    // 有名称的标准控件已由无障碍树和常规 DOM 扫描收录。
    if (label && el.matches('button, a[href], [role="button"], [role="link"], [role="menuitem"]')) continue;
    const avatar = avatarClass.test(el.getAttribute('class') || '') || Array.from(el.querySelectorAll('[class*="avatar" i], img[alt]')).some(child =>
      avatarClass.test(child.getAttribute('class') || '') || /头像|avatar|profile (?:picture|photo)/i.test(child.getAttribute('alt') || ''),
    );
    if (!avatar && other.length >= 12) continue;
    const name = avatar ? '账户菜单' : label.slice(0, 40) || '菜单触发器';
    (avatar ? account : other).push({ role: 'button', name, locator: locatorOf(el), menuTrigger: true });
  }
  return account.concat(other).slice(0, 12);
}
