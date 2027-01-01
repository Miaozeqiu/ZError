// Executed only in the host's isolated world. Export fixed classifications and
// node handles. Never return DOM text, input values or page-provided selectors.
(function (expectedURL) {
  if (window === top || location.href !== expectedURL) return null
  const point = node => {
    if (!node?.isConnected || node.ownerDocument !== document || node.closest('[hidden],[inert],[aria-hidden="true"]') ||
      !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null
    const box = node.getBoundingClientRect()
    if (box.width < 2 || box.height < 2) return null
    const x = box.left + box.width / 2, y = box.top + box.height / 2
    const hit = document.elementFromPoint(x, y)
    if (!hit || !(node === hit || node.contains(hit)) || hit.closest('iframe,frame,embed,object')) return null
    return { x, y, width: innerWidth, height: innerHeight }
  }
  const list = [...document.querySelectorAll('input')]
  if (list.length > 80) return null
  const editable = list.filter(e => ['text', 'email', 'tel', 'number', 'password'].includes(e.type) && point(e))
  // Login-method links and a help page mentioning a code are not challenges.
  // Return only a fixed classification, never the page's text or a code.
  const codeField = e => e.matches('[autocomplete~="one-time-code" i]') ||
    /验证码|动态码|captcha|verification code|\botp\b/i.test([e.placeholder, e.getAttribute('aria-label')].join(' '))
  const visible = (document.body?.innerText || '').slice(0, 4000)
    .split(/\r?\n/).map(s => s.trim()).filter(s => !/^(?:切换(?:至|到)?|使用|改用)?(?:手机|短信|邮箱)?验证码登[录陆]$|^(?:获取|发送|收不到|未收到)(?:手机|短信|邮箱)?验证码[?？]?$/.test(s)).join('\n')
  const rejected = /(?:帐号|账号|邮箱|密码|用户|登录|登陆).{0,18}(?:错误|有误|不正确|不匹配|不存在|异常|频繁|限制|失败|锁定)|incorrect password|invalid credentials/i.test(visible)
  const expired = /(?:验证(?:码)?|captcha).{0,10}(?:过期|失效|超时|错误|失败|不可用|加载不出|expired|failed)/i.test(visible)
  const slider = /(?:请|按住|向右|拖动|滑动).{0,12}(?:滑块|拼图)|滑块.{0,18}(?:右边|拼图|验证)|slide to verify/i.test(visible)
  const select = /(?:请|依次).{0,10}(?:点选|点击).{0,14}(?:图|字|顺序)|(?:按|依照).{0,6}顺序.{0,6}(?:点选|点击)/.test(visible)
  const otp = editable.find(codeField)
  const imageCode = /(?:图形|图片|图中|图像).{0,5}验证码/.test(visible + ' ' + (otp?.placeholder || ''))
  const prompt = /请(?:先|您|点击|按照提示)?(?:完成|进行|通过)(?:安全|人机|身份)?验证|请输入.{0,10}验证码|请验证(?:您|身份)|verify you are human/i.test(visible)
  const signal = rejected ? 'rejected' : expired ? 'verification_error' : slider ? 'slider' : select ? 'select'
    : imageCode && (otp || prompt) ? 'image' : otp ? 'code' : prompt ? 'verification'
    : /验证码|安全验证|滑块|拖动拼图|完成验证|请验证|captcha|two.factor/i.test(visible) ? 'mention' : ''
  const inputs = editable.filter(e => !codeField(e))
  if (inputs.length !== 2 || inputs[0].type === 'password' || inputs[1].type !== 'password') return null
  const [account, password] = inputs
  if (account.form !== password.form ||
      [account, password].some(e => e.readOnly || e.matches(':disabled,[aria-disabled=true]'))) return null
  const actions = [...document.querySelectorAll('a,button,[role="button"],input[type="submit"]')]
  if (actions.length > 100) return null
  const buttons = actions.filter(e => {
    if (!point(e) || (e.form && e.form !== password.form) || e.target === '_blank' || e.hasAttribute('download')) return false
    if (e.tagName === 'A' && e.hasAttribute('href') && !/^(?:#.*|javascript:\s*(?:void\s*\(\s*0\s*\))?\s*;?|)$/i.test(e.getAttribute('href').trim())) return false
    const label = (e.type === 'submit' && e.tagName === 'INPUT' ? e.getAttribute('value') : e.innerText) || e.getAttribute('aria-label') || ''
    return /^(?:立即登录|登录|登陆|signin|login)$/i.test(label.replace(/\s+/g, ''))
  })
  if (buttons.length !== 1) return null
  const submit = buttons[0]
  // Some sign-in forms suppress autofill with new-password. Require
  // corroboration from the enclosing form AND a visible recovery link.
  if (password.matches('[autocomplete~="new-password" i]')) {
    const form = password.form
    if (!form || !form.contains(submit) || !/(?:^|[-_])(?:log[-_]?in|sign[-_]?in)(?:[-_]|$)/i.test(form.id) ||
        !actions.some(e => e.tagName === 'A' && form.contains(e) && point(e) &&
          /^(?:忘记密码|forgot(?:your)?password)[?？]?$/i.test(e.innerText.replace(/\s+/g, '')))) return null
  }
  const hint = account.type + ' ' + account.placeholder + ' ' + (account.getAttribute('aria-label') || '')
  const kind = /邮箱|e-?mail/i.test(hint) ? 'email' : /手机|电话|tel|phone/i.test(hint) ? 'phone' : 'account'
  const blocked = signal === 'rejected' || signal === 'verification_error' ? 'rejected'
    : signal === 'mention' ? 'unconfirmed' : signal ? 'challenge' : ''
  const disabled = submit.matches(':disabled,[aria-disabled=true]') || /(?:^|\s)(?:btn)?disabled(?:\s|$)/i.test(submit.className)
  return { account, password, submit, info: JSON.stringify({
    kind, blocked, signal, disabled, hasAccount: !!account.value, hasPassword: !!password.value,
    account: point(account), password: point(password), submit: point(submit)
  }) }
})
