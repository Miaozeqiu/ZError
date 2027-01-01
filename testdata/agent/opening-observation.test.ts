import { describe, expect, it, vi } from 'vitest'
import { attachmentReceipt, captureOpeningPage, openingObservation } from '../../src/services/agent/openingObservation'
import { invalidatePageSnap, rememberPageSnap } from '../../src/services/browser/engine/pageSnap'

const url = 'https://example.test/board'
const tab = { id: 'this-tab', url, revision: 2, userControls: false }
const page = {
  url,
  observed_browser_id: tab.id,
  observation_id: 'call-1',
  observed_at: Date.now(),
  snapshot: '- heading "目录" [ref=e1]\n- textbox "搜索" [ref=e2] value="私密内容"',
  refs: [{ locator: 'internal-only' }],
}

describe('a single in-scope host read before the first model request', () => {
  it('only attaches a browser-controlled ordinary page, never authentication pages or known sites', () => {
    expect(captureOpeningPage(tab)).toMatchObject({ id: tab.id, revision: 2, url })
    expect(captureOpeningPage({ ...tab, userControls: true })).toBeUndefined()
    for (const other of [
      'https://i.chaoxing.com/base',
      'zerror://home',
      'https://a:b@example.test',
      'https://example.test/login',
      'https://passport.example.test/',
      'https://example.test/?token=a',
      'https://example.test/?apiKey=a',
      'https://example.test/?%74oken=a',
      'https://example.test/?accessToken=a',
      'https://example.test/#/sign-in',
      'https://passport2.example.test/home',
      'https://example.test/?next=%2Foauth2%2Fauthorize',
      'https://example.test/settings?sessionId=123',
      'https://example.test/checkout',
      'https://example.test/%ff',
    ]) {
      expect(captureOpeningPage({ ...tab, url: other })).toBeUndefined()
    }
  })
  it('uses the observation ID from the host, excluding entered values and private lookup metadata', async () => {
    const read = vi.fn().mockResolvedValue(page)
    const now = { ...tab }
    const receipt = await openingObservation(tab, () => now, read)
    expect(read).toHaveBeenCalledWith(tab.id)
    expect(receipt?.id).toBe('call-1')
    expect(receipt?.result).toContain('目录')
    expect(receipt?.result).not.toMatch(/私密内容|internal-only/)
    expect(receipt?.current()).toBe(true)
    now.revision++
    expect(receipt?.current()).toBe(false)
  })
  it('stores metadata alone, even when a failed host read echoes page content', () => {
    expect(attachmentReceipt(tab, page)).toEqual({
      ok: true, url, observation_id: 'call-1', observed_browser_id: tab.id, observed_at: page.observed_at, attachment_only: true,
    })
    const rejected = attachmentReceipt(tab, { ...page, ok: false, error: page.snapshot })
    expect(rejected.ok).toBe(false)
    expect(JSON.stringify(rejected)).not.toMatch(/私密内容|internal-only|目录/)
  })
  it('rechecks the lifetime before a delayed request even if the URL and tab stay unchanged', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(page.observed_at)
    try {
      const read = await openingObservation(tab, () => tab, async () => page)
      clock.mockReturnValue(page.observed_at + 120_000)
      expect(read?.current()).toBe(true)
      clock.mockReturnValue(page.observed_at + 120_001)
      expect(read?.current()).toBe(false)
    } finally { clock.mockRestore() }
  })
  it.each([
    { ok: false },
    { busy: true },
    { protectedSnapshot: true },
    { sensitive: true },
    { captcha: true },
    { loginRequired: true },
    { loginInput: true },
    { httpStatus: 403 },
    { snapshotStale: true },
    { observed_browser_id: 'another' },
    { url: url + '/moved' },
    { snapshot: '' },
    { observation_id: '' },
    { observed_at: undefined },
    { observed_at: Number.NaN },
    { observed_at: Date.now() - 125_000 },
    { observed_at: Date.now() + 60_000 },
  ])('does not inject unusable evidence %o', async flags => {
    expect(
      await openingObservation(
        tab,
        () => tab,
        async () => ({ ...page, ...flags }),
      ),
    ).toBeUndefined()
  })
  it.each([{ revision: 4 }, { id: 'another' }, { userControls: true }, { url: url + '/moved' }])(
    'skips dispatch after user changes %o',
    async flags => {
      const read = vi.fn()
      expect(await openingObservation(tab, () => ({ ...tab, ...flags }), read)).toBeUndefined()
      expect(read).not.toHaveBeenCalled()
    },
  )
  it('rejects a same-URL document replacement before and after a read', async () => {
    const stamp = (documentStamp: number) => rememberPageSnap(tab.id, { url, title: '', snapshot: 'ok', refs: [], documentStamp })
    const read = vi.fn().mockResolvedValue(page)
    try {
      stamp(1)
      const attachment = captureOpeningPage(tab)!
      stamp(2)
      expect(await openingObservation(attachment, () => tab, read)).toBeUndefined()
      expect(read).not.toHaveBeenCalled()
      const receipt = await openingObservation(captureOpeningPage(tab)!, () => tab, read)
      expect(receipt?.current()).toBe(true)
      stamp(3)
      expect(receipt?.current()).toBe(false)
    } finally { invalidatePageSnap(tab.id) }
  })
  it('skips an already protected page and checks for a takeover during the read', async () => {
    const read = vi.fn()
    rememberPageSnap(tab.id, { url, sensitive: true, title: '', refs: [], snapshot: 'blocked' })
    try {
      expect(await openingObservation(tab, () => tab, read)).toBeUndefined()
      expect(read).not.toHaveBeenCalled()
    } finally {
      invalidatePageSnap(tab.id)
    }
    const now = { ...tab }
    expect(
      await openingObservation(
        tab,
        () => now,
        async () => {
          now.revision++
          return page
        },
      ),
    ).toBeUndefined()
  })
})
