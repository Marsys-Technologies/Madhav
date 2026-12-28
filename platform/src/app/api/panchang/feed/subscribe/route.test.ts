import { NextRequest } from 'next/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerFeedToken } from '@/lib/panchang/feed_revocations'
import { verifyFeedToken } from '@/lib/security/sign_url'
import { POST } from './route'

vi.mock('@/lib/panchang/feed_revocations', () => ({ registerFeedToken: vi.fn() }))
vi.mock('@/lib/firebase/server', () => ({ getServerUser: async () => ({ uid: 'fixture' }) }))

const subscribe = () => POST(new NextRequest('https://untrusted.invalid/api/panchang/feed/subscribe', {
  method: 'POST', body: JSON.stringify({ location: 'mumbai' }),
}))

beforeEach(() => {
  vi.stubEnv('APP_URL', 'https://configured.invalid/')
  vi.stubEnv('PANCHANG_FEED_SIGNING_KEY', 'test-only-calendar-key')
  vi.stubEnv('SESSION_SECRET', 'different-secret')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it('registers a revocable signed link on the configured origin using the dedicated key', async () => {
  const response = await subscribe()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  const { feed_url, jti } = await response.json()
  const url = new URL(feed_url)
  expect(url.origin).toBe('https://configured.invalid')
  expect(url.pathname).toBe('/api/panchang/feed.ics')
  const token = url.searchParams.get('token')!
  expect(verifyFeedToken(token)).toMatchObject({ ok: true, payload: { jti, location: 'mumbai' } })
  expect(registerFeedToken).toHaveBeenCalledWith(expect.objectContaining({ jti, user_id: 'fixture' }))
  vi.stubEnv('PANCHANG_FEED_SIGNING_KEY', undefined)
  expect(verifyFeedToken(token)).toEqual({ ok: false, reason: 'tampered' })
})

it.each(['', 'http://insecure.invalid', 'https://user@different.invalid'])('refuses unsafe origin %s before issuing a registration', async origin => {
  vi.stubEnv('APP_URL', origin)
  expect((await subscribe()).status).toBe(500)
  expect(registerFeedToken).not.toHaveBeenCalled()
})
