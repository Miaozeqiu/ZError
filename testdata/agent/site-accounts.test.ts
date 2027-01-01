import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { forgetSiteAccount, rememberSiteAccount, siteAccountOf, siteAccountsPrompt, platformFromUrl, siteAccountsReady, siteAccountsState } from '../../src/services/agent/siteAccounts'
const refs = (site: string) => ({ account: `{{secret:site/${site}/account}}`, password: `{{secret:site/${site}/password}}` })
beforeEach(async () => { await siteAccountsReady; await new Promise(resolve => setTimeout(resolve, 0)); siteAccountsState.rows = {} })
afterEach(() => { Object.keys(siteAccountsState.rows).forEach(forgetSiteAccount) })
describe('site credential references', () => {
  it('checks the page origin, website and field before disclosing a handle', () => {
    rememberSiteAccount('zjooc', refs('zjooc'))
    for (const url of ['http://www.zjooc.cn', 'https://x@y.zjooc.cn', 'https://user:pw@www.zjooc.cn', 'zjooc']) {
      expect(siteAccountsPrompt(url)).toBe('')
    }
    for (const password of [refs('chaoxing').password, refs('zjooc').account, '{{secret:model/example/apiKey}}']) {
      siteAccountsState.rows.zjooc!.password = password
      const prompt = siteAccountsPrompt('https://www.zjooc.cn')
      expect(prompt).toContain('密码 未配置')
      expect(prompt).toContain(refs('zjooc').account)
    }
  })
  it('uses only references for the current website', () => {
    rememberSiteAccount('zjooc', refs('zjooc'))
    rememberSiteAccount('zhihuishu', refs('zhihuishu'))
    const prompt = siteAccountsPrompt('https://www.zjooc.cn/course')
    expect(prompt).toContain('在浙学')
    expect(prompt).toContain(refs('zjooc').password)
    expect(prompt).not.toContain(refs('zhihuishu').password)
    expect(prompt).toContain('secret_ref')
  })
  it('does not inject a just-entered plaintext value while encryption is pending', () => {
    rememberSiteAccount('chaoxing', { account: 'synthetic-user', password: 'synthetic-private-value' })
    const prompt = siteAccountsPrompt('https://passport2.chaoxing.com/login')
    expect(prompt).not.toContain('synthetic-user')
    expect(prompt).not.toContain('synthetic-private-value')
  })
  it('does not borrow credentials from another website or an unknown custom subdomain', () => {
    rememberSiteAccount('example.com', refs('example.com'))
    expect(siteAccountsPrompt('https://unknown.example.com')).toBe('')
    expect(siteAccountsPrompt('https://zjooc.cn')).toBe('')
    expect(platformFromUrl('https://www.example.com/login')).toBe('example.com')
  })
  it('shares references across a configured login domain', () => {
    rememberSiteAccount('menhu.haou.edu.cn', refs('menhu.haou.edu.cn'))
    expect(siteAccountsPrompt('https://authserver.open.ha.cn/login')).toContain(refs('menhu.haou.edu.cn').password)
  })
  it('forgetting an account also removes the prompt on its configured login domain', () => {
    const host = 'menhu.haou.edu.cn'
    const login = 'https://authserver.open.ha.cn/login'
    rememberSiteAccount(host, refs(host))
    expect(siteAccountsPrompt(login)).toContain(refs(host).account)
    forgetSiteAccount(host)
    expect(siteAccountOf(host)).toBeNull()
    expect(siteAccountsPrompt(login)).toBe('')
  })
})
