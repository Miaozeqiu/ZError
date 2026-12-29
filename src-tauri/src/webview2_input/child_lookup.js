(function (hint) {
  // Probe only. An inherited about:blank editor can be readable even when its
  // provisional document is missing from Page.getFrameTree. Never count top.
  let candidate = null, seen = 0, ambiguous = false;
  function visit(doc, depth) {
    if (depth > 16) throw new Error('Frame depth exceeded');
    for (const frame of doc.querySelectorAll('iframe,frame')) {
      if (++seen > 128) throw new Error('Frame count exceeded');
      let child = null, name = '', url = '';
      try {
        child = frame.contentDocument;
        if (child) {
          name = child.defaultView.name;
          url = child.location.href;
        }
      } catch { child = null; }
      if (hint === name || hint === frame.id || hint === frame.name ||
          hint === frame.getAttribute('mid') || hint === frame.getAttribute('data-mid') ||
          (child ? url : frame.src || '').includes(hint)) {
        if (candidate) { ambiguous = true; return; }
        candidate = frame;
      }
      if (child && !ambiguous) visit(child, depth + 1);
      if (ambiguous) return;
    }
  }
  if (!hint) return null;
  visit(document, 0);
  return ambiguous ? 'ambiguous' : candidate;
})
