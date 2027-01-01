import { describe, expect, it } from 'vitest'
import fixture from './secret-literals.json'
import { isSecretReference, siteSecretSlot } from '../../src/services/security/secretReference'
import { rememberRedaction, redactObject } from '../../src/services/security/secretRedaction'

describe('原生端与前端共用的凭据样例', () => {
  it('按字面最长匹配，重复脱敏保留引用和隐藏标记', () => {
    for (const [id, value] of Object.entries(fixture.values)) rememberRedaction(value, '{{secret:' + id + '}}', new AbortController().signal)
    for (const [input, expected, unbound] of fixture.cases) {
      const options = { unboundSiteCredentials: unbound === true }
      expect(redactObject(input, options)).toEqual(expected)
      expect(redactObject(expected, options)).toEqual(expected)
    }
  })

  it('引用必须完整，API Key 和无效字段不能冒充网页登录凭据', () => {
    expect(siteSecretSlot('{{secret:site/demo.example/password}}')).toEqual({ site: 'demo.example', field: 'password' })
    for (const value of ['', '{{secret:}}', '{{secret:x}', '{{secret:x}}{{secret:y}}', 'a{{secret:x}}', '{{secret:x}}x']) {
      expect(isSecretReference(value)).toBe(false)
    }
    for (const value of ['{{secret:model/test/apiKey}}', '{{secret:site//account}}', '{{secret:site/demo/password/extra}}']) {
      expect(siteSecretSlot(value)).toBeUndefined()
    }
  })
})
