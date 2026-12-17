function browserElementAction(action, args, other) {
  const el = this
  const fail = (error, reason = 'invalid') => ({ ok: false, reason, error, dispatched: false })
  if (!el?.isConnected) return fail('元素已移除，请重新读取页面')
  const document = el.ownerDocument
  const view = document.defaultView
  if (action.startsWith('file_')) {
    if (el.tagName !== 'INPUT' || el.type !== 'file' || el.matches(':disabled') || el.webkitdirectory) return fail('目标不是可用的文件输入框')
    const origin = document.location?.origin
    if (!origin || origin === 'null') return fail('无法确认文件交给哪个网页')
    globalThis.__zerrorUploadTargets ??= new WeakMap()
    const pins = globalThis.__zerrorUploadTargets
    if (action === 'file_probe') {
      pins.set(el, { token: args.token, origin })
      return { ok: true, origin, accept: el.accept }
    }
    const pin = pins.get(el)
    if (!pin || pin.token !== args.token || pin.origin !== origin) return fail('文件控件或网页已更换，请重新选择文件')
    if (action === 'file_validate') return { ok: true }
    if (action === 'file_apply') {
      const bytes = Uint8Array.from(atob(args.bytes), value => value.charCodeAt(0))
      const files = new view.DataTransfer()
      files.items.add(new view.File([bytes], args.name, { type: args.contentType }))
      el.files = files.files
      el.dispatchEvent(new view.Event('input', { bubbles: true, composed: true }))
      el.dispatchEvent(new view.Event('change', { bubbles: true }))
      pins.delete(el)
      return { ok: true, files: [args.name], dispatched: true }
    }
    if (action === 'file_result') {
      pins.delete(el)
      const files = Array.from(el.files, file => file.name)
      return { ok: files.length > 0, files, dispatched: true, ...(files.length ? {} : { error: '网页没有保留文件，请检查页面反馈' }) }
    }
    return fail('不支持的文件控件操作')
  }
  if (action === 'scroll') {
    const beforeX = el.scrollLeft
    const beforeY = el.scrollTop
    el.scrollBy({ left: args.x, top: args.y, behavior: 'instant' })
    return { ok: true, deltaX: el.scrollLeft - beforeX, deltaY: el.scrollTop - beforeY }
  }
  if (action === 'select') {
    if (el.tagName !== 'SELECT' || el.matches(':disabled')) return fail('目标不是可用的原生下拉框')
    const options = Array.from(el.options)
    const requested = args.values ?? [args.value]
    if (!el.multiple && requested.length !== 1) return fail('该下拉框只支持选择一项')
    const selected = new Set()
    for (const requestedValue of requested) {
      const values = options.filter(option => option.value === requestedValue)
      const matches = values.length ? values : options.filter(option => option.label.trim() === requestedValue)
      if (!matches.length) return fail('下拉框里没有该选项', 'not_found')
      if (matches.length !== 1) return fail('匹配到多个同名选项，请提供唯一的 value', 'ambiguous')
      if (matches[0].matches(':disabled')) return fail('该选项已禁用', 'disabled')
      selected.add(matches[0])
    }
    if (options.some(option => option.selected !== selected.has(option))) {
      if (el.multiple) {
        const setter = Object.getOwnPropertyDescriptor(view.HTMLOptionElement.prototype, 'selected').set
        for (const option of options) setter.call(option, selected.has(option))
      } else {
        const setter = Object.getOwnPropertyDescriptor(view.HTMLSelectElement.prototype, 'selectedIndex').set
        setter.call(el, selected.values().next().value.index)
      }
      el.dispatchEvent(new view.Event('input', { bubbles: true, composed: true }))
      el.dispatchEvent(new view.Event('change', { bubbles: true }))
    }
    const ok = options.every(option => option.selected === selected.has(option))
    return { ok, dispatched: true, value: el.value, values: Array.from(el.selectedOptions, option => option.value),
      text: Array.from(el.selectedOptions, option => option.label.trim()).join('、'),
      ...(!ok ? { error: '页面未保留选中状态，请重新读取页面' } : {}) }
  }
  if (action === 'drag') {
    if (!other?.isConnected || other.ownerDocument !== document || other === el) return fail('拖拽起点和终点必须是同一文档中的不同元素')
    function point(node) {
      const rect = node.getBoundingClientRect()
      return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }
    }
    const bounds = el.getBoundingClientRect()
    const endBounds = other.getBoundingClientRect()
    if (!bounds.width || !bounds.height || !endBounds.width || !endBounds.height) return fail('拖拽目标不可见', 'hidden')
    const from = point(el)
    const to = point(other)
    if (args.mode === 'pointer') {
      const fire = (target, phase, coords, buttons) => {
        const init = { ...coords, view, buttons, bubbles: true, composed: true, cancelable: true }
        if (view.PointerEvent) target.dispatchEvent(new view.PointerEvent('pointer' + phase, { ...init, pointerType: 'mouse', pointerId: 1, isPrimary: true }))
        target.dispatchEvent(new view.MouseEvent('mouse' + phase, init))
      }
      fire(el, 'down', from, 1)
      fire(el, 'move', { clientX: from.clientX + (to.clientX - from.clientX) / 4, clientY: from.clientY + (to.clientY - from.clientY) / 4 }, 1)
      fire(other, 'move', to, 1)
      fire(other, 'up', to, 0)
      return { ok: true, dispatched: true }
    }
    const transfer = new view.DataTransfer()
    transfer.effectAllowed = 'all'
    const fire = (target, type, coords) => target.dispatchEvent(new view.DragEvent(type, {
      ...coords, bubbles: true, composed: true, cancelable: true, dataTransfer: transfer,
    }))
    if (!fire(el, 'dragstart', from)) return fail('页面取消了拖拽')
    fire(other, 'dragenter', to)
    const accepted = !fire(other, 'dragover', to)
    if (accepted) fire(other, 'drop', to)
    fire(el, 'dragend', to)
    return { ok: accepted, dispatched: true, ...(accepted ? {} : { error: '目标区域未接受拖放' }) }
  }
  return fail('不支持的元素操作')
}
