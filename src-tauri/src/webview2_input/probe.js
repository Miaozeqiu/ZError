function(checkLink){
  if (this.nodeType!==1) return {ok:false,reason:this.reason||'invalid'};
  if (!this.isConnected) return {ok:false,reason:'not_found'};
  if (this.matches(':disabled,[aria-disabled="true"]')) return {ok:false,reason:'disabled'};
  this.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
  const r=this.getBoundingClientRect();
  let x=r.left+r.width/2,y=r.top+r.height/2,win=this.ownerDocument.defaultView;
  if(r.width<1||r.height<1||this.ownerDocument.defaultView.getComputedStyle(this).visibility==='hidden') return {ok:false,reason:'hidden'};
  let hit=win.document.elementFromPoint(x,y);
  const roots=[];
  for (let root=this.getRootNode?.(); root?.host; root=root.host.getRootNode()) roots.push(root);
  const pin=win.__zeShadowInputPins?.get?.(this);
  if ((roots.length && !pin) || (pin && !pin())) return {ok:false,reason:'invalid',retry:false,requiresRefresh:true};
  // At document level a hit in an open component resolves to its host.
  // Verify every outer layer before accepting the inner point.
  while(roots.length) {
    const root=roots.pop();
    if (hit!==root.host) return {ok:false,reason:'covered'};
    hit=root.elementFromPoint?.(x,y);
  }
  if(!hit || !(hit===this || this.contains(hit))) return {ok:false,reason:'covered'};
  try {
    while(win!==top){
      const f=win.frameElement,b=f.getBoundingClientRect();
      x=b.left+(x+f.clientLeft)*b.width/(f.offsetWidth||b.width);
      y=b.top+(y+f.clientTop)*b.height/(f.offsetHeight||b.height);
      win=f.ownerDocument.defaultView;
      if(win.document.elementFromPoint(x,y)!==f) return {ok:false,reason:'covered'};
    }
  }catch { return {ok:false,reason:'invalid'}; }
  // Only the native click path requests a binding. A ready probe never returns
  // the label, destination or any other attribute to callers.
  const menu = checkLink && !pin && this.ownerDocument === top.document && top.frames.length > 0 &&
    this.matches('a:not([role]),a[role=""],[role="tab"],[role="link"],[role="menuitem"]') &&
    !this.isContentEditable && !this.hasAttribute('aria-checked') &&
    !this.closest('[data-zerror-private]') && !this.querySelector('input,textarea,[data-zerror-private]');
  const navigation = menu ? {
    hovered: this.matches(':hover'),
    focusedFrame: top.document.activeElement?.matches('iframe,frame') === true,
    binding: [this.tagName, this.textContent.slice(0, 2048), ...[
      'href','target','id','role','name','title','aria-label','aria-checked','aria-disabled','aria-selected','type'
    ].map(name => this.getAttribute(name))]
  } : undefined;
  // Only explicit state carriers can be checked. Never infer checked=false
  // from an arbitrary element whose text happens to look like a checkbox.
  const native = this.matches('input[type=checkbox],input[type=radio]');
  const aria = this.matches(':is([role=checkbox],[role=radio],[role=switch]):is([aria-checked=true],[aria-checked=false])');
  const marker = this.matches('span.check-input:empty:not([role],[aria-checked])') &&
    !this.closest('a,button,[contenteditable],[aria-disabled=true]');
  const checked = native ? !!this.checked : aria ? this.getAttribute('aria-checked') === 'true'
    : marker && this.classList.contains('checked-input');
  return {ok:true,x,y,navigation,editable:this.isContentEditable||this.tagName==='TEXTAREA'||this.tagName==='INPUT',
    password:this.type==='password',readonly:!!this.readOnly,checked,checkable:native||aria||marker};
}
