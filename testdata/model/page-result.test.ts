import { expect, it } from 'vitest'
import { projectToolResult } from '../../src/services/model/toolResultProjection'

it('大型网页保留完整可见行和登录状态，不让重复的 refs 挤掉全部正文', () => {
  const raw = JSON.stringify({
    refs: Array(250).fill({ name: '推荐卡片' }), captcha: true, protectedSnapshot: true,
    observed_browser_id: 'here', observation_id: 'obs', snapshot: '请完成安全验证\n- textbox "邮箱" [ref=e2]\n' + '主文'.repeat(800),
  })
  const value = projectToolResult(raw, 640, 'record')
  expect(value.length).toBeLessThanOrEqual(640)
  expect(JSON.parse(value)).toMatchObject({
    captcha: true, protectedSnapshot: true, snapshotTruncated: true, observation_id: 'obs',
    snapshot: '请完成安全验证\n- textbox "邮箱" [ref=e2]', history_ref: 'record',
  })
  expect(value).not.toContain('推荐卡片')
})
