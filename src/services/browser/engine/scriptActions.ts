import { asObject, evalBrowserView, waitMs } from '../eval'
import { buildLocatedActionScript, isRetryableReason } from './locate'
import { ACT_POLL_MS, type ActOp, type BrowserLocator } from './types'
import { VIRTUAL_MOUSE_JS } from './virtualMouse'

const script = (locator: BrowserLocator, op: ActOp, text = '') => buildLocatedActionScript(locator, `
  var ready = __zeReady(el, loc);
  if (!ready.ok) return ready;
  var op = ${JSON.stringify(op)}, text = ${JSON.stringify(text)};
  if (op === 'ready') return Object.assign(ready, {credentialField: __zeCredentialField(el)});
  ${op === 'ready' ? '' : VIRTUAL_MOUSE_JS}
  if (op === 'hover') {
    var rect = el.getBoundingClientRect();
    var x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    var doc = el.ownerDocument;
    var target = doc.elementFromPoint(x, y);
    if (!target || !el.contains(target)) return __zeFail('covered', {cover:__zeLabel(target).slice(0,40)});
    __zeMouseOn(el, 'move');
    var previous = window.__ZE_HOVER_TARGET__ && window.__ZE_HOVER_TARGET__.deref();
    if (previous && !previous.isConnected) previous = null;
    function dispatch(node, type, related, bubbles) {
      var view = node.ownerDocument.defaultView;
      var init = {bubbles:bubbles, composed:bubbles, view:view, clientX:x, clientY:y,
        relatedTarget:related && related.ownerDocument === node.ownerDocument ? related : null};
      if (view.PointerEvent) node.dispatchEvent(new view.PointerEvent('pointer'+type, {...init, pointerType:'mouse', pointerId:1, isPrimary:true}));
      node.dispatchEvent(new view.MouseEvent('mouse'+type, init));
    }
    if (previous !== target) {
      if (previous) dispatch(previous, 'out', target, true);
      for (var left = previous; left && !left.contains(target); left = left.parentElement) dispatch(left, 'leave', target, false);
      if (!target.isConnected) return __zeFail('invalid', {error:'悬停目标已移除，请重新读取页面'});
      dispatch(target, 'over', previous, true);
      var entering = [];
      for (var next = target; next && (!previous || !next.contains(previous)); next = next.parentElement) entering.push(next);
      while (entering.length) dispatch(entering.pop(), 'enter', previous, false);
    }
    dispatch(target, 'move', null, true);
    if (typeof WeakRef === 'function') window.__ZE_HOVER_TARGET__ = new WeakRef(target);
    return {ok:true, text:ready.text, input:'dom_events', hint:'当前系统 WebView 通过页面事件悬停，CSS :hover 样式可能不会触发。'};
  }
  if (op === 'fill') {
    var blocked = () => __zeFail('invalid', {retry:false, dispatched:false, error:'账号密码请通过安全表单填写，或在浏览器中手动登录。'});
    if (__zeCredentialField(el)) return blocked();
    var tag = String(el.tagName || '').toLowerCase();
    var inputType = String(el.type || '').toLowerCase();
    if (el.readOnly || el.disabled || (tag === 'input' && /^(checkbox|radio|file|hidden|button|submit|reset|image|range|color)$/.test(inputType))
      || (!el.isContentEditable && tag !== 'input' && tag !== 'textarea'))
      return __zeFail('readonly', {retry:false});
    var view = el.ownerDocument.defaultView;
    __zeMouseOn(el, 'type');
    el.focus();
    if (__zeCredentialField(el)) return blocked();
    if (el.isContentEditable) el.textContent = text;
    else {
      var prototype = tag === 'textarea' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
      var setter = Object.getOwnPropertyDescriptor(prototype, 'value').set;
      setter.call(el, text);
    }
    el.dispatchEvent(new view.Event('input', {bubbles:true}));
    el.dispatchEvent(new view.Event('change', {bubbles:true}));
    var actual = String(el.isContentEditable ? el.textContent : el.value);
    var ok = el.isConnected && actual === text;
    return {ok:ok, filled:ok, length:text.length, dispatched:true, retry:false,
      error:ok?undefined:'目标输入框内容与要求不一致，请重新读取页面'};
  }
  __zeMouseOn(el, 'click');
  el.focus(); el.click();
  return {ok:true, text:__zeLabel(el).slice(0,80)};
`)

/** 系统 WebView 使用已有的固定 DOM 算法；只轮询只读探测，写入最多投递一次。 */
export const pageScriptAction = async (id: string, op: ActOp, locators: BrowserLocator[], text?: string, timeout = 1500) => {
  if (!['click', 'fill', 'ready', 'hover'].includes(op) || locators.some(row => row.backend || row.frameId || row.loaderId)) {
    return { ok: false, reason: 'invalid', retry: false, error: '当前引擎不支持此操作或节点身份，请重新读取页面' }
  }
  const deadline = Date.now() + timeout
  let last: Record<string, unknown> = { ok: false, reason: 'not_found' }
  do {
    for (const locator of locators) {
      last = asObject(await evalBrowserView(id, script(locator, 'ready')))
      if (last.ok) {
        if (op === 'ready') return last
        if (op === 'fill' && last.credentialField) return {
          ok: false, reason: 'invalid', retry: false, dispatched: false, error: '账号密码请通过安全表单填写，或在浏览器中手动登录。',
        }
        // 写入异常可能意味着动作已执行，交给调用方读取状态，不在这里重试。
        return asObject(await evalBrowserView(id, script(locator, op, text)))
      }
      if (!isRetryableReason(String(last.reason || 'not_found'))) return last
    }
    if (Date.now() >= deadline) break
    await waitMs(ACT_POLL_MS)
  } while (Date.now() < deadline)
  return last
}
