function __zeMouseTop(view){
  var current = view || window;
  while (current.parent && current.parent !== current) {
    try {
      var parent = current.parent;
      if (!parent.document) break;
      current = parent;
    } catch (_) { break; }
  }
  return current;
}
function __zeMousePoint(el){
  var rect = el.getBoundingClientRect();
  var x = rect.left + rect.width / 2;
  var y = rect.top + rect.height / 2;
  var view = el.ownerDocument.defaultView || window;
  var top = __zeMouseTop(view);
  while (view !== top) {
    var frame = view.frameElement;
    if (!frame) break;
    var bounds = frame.getBoundingClientRect();
    var sx = frame.offsetWidth ? bounds.width / frame.offsetWidth : 1;
    var sy = frame.offsetHeight ? bounds.height / frame.offsetHeight : 1;
    x = bounds.left + (x + frame.clientLeft) * sx;
    y = bounds.top + (y + frame.clientTop) * sy;
    view = view.parent;
  }
  return { x: x, y: y, view: top };
}
function __zeEnsureMouse(view){
  var top = view || __zeMouseTop();
  var doc = top.document;
  var root = doc.getElementById('__ze_mouse_root');
  if (root && top.__ZE_MOUSE__) return top.__ZE_MOUSE__;
  root = doc.createElement('div');
  root.id = '__ze_mouse_root';
  root.setAttribute('aria-hidden', 'true');
  root.style.setProperty('pointer-events', 'none', 'important');
  root.style.visibility = 'hidden';
  var style = doc.createElement('style');
  style.textContent = '#__ze_mouse_root{position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none !important;overflow:visible;}'
    + '#__ze_mouse_root *{pointer-events:none !important;}'
    + '#__ze_mouse_root .ze-m{position:absolute;top:0;left:0;width:23px;height:30px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.26));}'
    + '#__ze_mouse_root .ze-m.is-moving{transition:transform 110ms ease-out;}'
    + '#__ze_mouse_root .ze-ring{position:absolute;left:0;top:0;width:24px;height:24px;margin:-12px 0 0 -12px;box-sizing:border-box;border-radius:50%;border:2px solid #1675ed;opacity:0;}'
    + '#__ze_mouse_root .ze-ring.is-on{animation:ze-mouse-ring 320ms ease-out;}'
    + '#__ze_mouse_root .ze-chip{position:absolute;left:0;top:0;padding:3px 7px;border-radius:6px;background:#18212f;color:#fff;font:11px/1.2 system-ui,sans-serif;transform:translate(20px,-6px);white-space:nowrap;}'
    + '@keyframes ze-mouse-ring{0%{transform:scale(.45);opacity:.65}100%{transform:scale(1.6);opacity:0}}'
    + '@media(prefers-reduced-motion:reduce){#__ze_mouse_root .ze-m.is-moving{transition:none}#__ze_mouse_root .ze-ring.is-on{animation:none}}';
  var ring = doc.createElement('div');
  ring.className = 'ze-ring';
  var chip = doc.createElement('div');
  chip.className = 'ze-chip';
  var cursor = doc.createElement('div');
  cursor.className = 'ze-m';
  var svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '23');
  svg.setAttribute('height', '30');
  svg.setAttribute('viewBox', '0 0 18 24');
  var arrow = doc.createElementNS(svg.namespaceURI, 'path');
  arrow.setAttribute('d', 'M1.2 1.2v16.2l4.4-3.7 3.1 7.4 2.5-1.1-3.1-7.3h6.3L1.2 1.2z');
  arrow.setAttribute('fill', '#1675ed');
  arrow.setAttribute('stroke', '#fff');
  arrow.setAttribute('stroke-width', '1.2');
  arrow.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(arrow);
  cursor.appendChild(svg);
  root.append(style, ring, chip, cursor);
  doc.documentElement.appendChild(root);

  var timer;
  var api = {
    act: function(kind, x, y, label){
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return;
      cursor.classList.toggle('is-moving', root.style.visibility === 'visible' && kind === 'move');
      cursor.style.transform = 'translate3d(' + (x - 1.2) + 'px,' + (y - 1.2) + 'px,0)';
      root.style.visibility = 'visible';
      if (kind === 'click' || kind === 'dblclick' || kind === 'rightclick' || kind === 'type') {
        ring.style.left = x + 'px';
        ring.style.top = y + 'px';
        ring.classList.remove('is-on');
        void ring.offsetWidth;
        ring.classList.add('is-on');
      }
      var text = String(label || '').trim();
      chip.textContent = text.length <= 18 ? text : '';
      chip.hidden = !chip.textContent;
      chip.style.left = x + 'px';
      chip.style.top = y + 'px';
      top.clearTimeout(timer);
      timer = top.setTimeout(function(){ api.cover(false); }, 1200);
    },
    cover: function(on){
      if (!on) {
        top.clearTimeout(timer);
        cursor.classList.remove('is-moving');
        ring.classList.remove('is-on');
      }
      root.style.visibility = on ? 'visible' : 'hidden';
    }
  };
  top.__ZE_MOUSE__ = api;
  return api;
}
function __zeMouseOn(el, kind, label){
  if (!el) return;
  try {
    var p = __zeMousePoint(el);
    __zeEnsureMouse(p.view).act(kind || 'click', p.x, p.y, label || '');
  } catch (_) {}
}
