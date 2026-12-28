import { NextRequest } from 'next/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { signFeedToken } from '@/lib/security/sign_url'
import { readFeedRegistration } from '@/lib/panchang/feed_revocations'
import { GET } from './route'

vi.mock('@/lib/panchang/feed_revocations', () => ({ readFeedRegistration: vi.fn() }))

const fetchDay = vi.fn(async (_url: string, init: RequestInit) => {
  const input = JSON.parse(String(init.body))
  return Response.json({ ok: true, panchang: {
    ...input,
    inauspicious: [{ label: 'rahu_kalam', start_utc: input.date + 'T05:00:00Z', end_utc: input.date + 'T06:24:00Z' }],
    special_yogas: [{ yoga: 'sample', stars: 4, start_utc: input.date + 'T01:00:00Z', end_utc: input.date + 'T02:00:00Z' }],
  } })
})

function request(location = 'new delhi') {
  const token = signFeedToken({ jti: 'fixture', location, issued_at: 1798372800, expires_at: 1798472800 })
  return new NextRequest('http://localhost/api/panchang/feed.ics?token=' + token)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-27T20:00:00Z'))
  vi.stubEnv('SESSION_SECRET', 'local-calendar-test-only')
  vi.stubEnv('PYTHON_SIDECAR_URL', 'http://local.invalid')
  vi.stubGlobal('fetch', fetchDay)
  vi.mocked(readFeedRegistration).mockResolvedValue({ revoked_at: null })
})
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('exports the actual window and yoga formats for 90 IST days with stable event ids', async () => {
  const result = await GET(request())
  expect(result.status).toBe(200)
  expect(result.headers.get('cache-control')).toContain('no-store')
  const text = await result.text()
  expect(fetchDay).toHaveBeenCalledTimes(90)
  expect(JSON.parse(String(fetchDay.mock.calls[0][1].body))).toMatchObject({ date: '2026-12-28', lat: 28.61, lon: 77.21 })
  expect(text).toContain('DTSTART:20261228T050000Z')
  expect(text).toContain('DTEND:20261228T062400Z')
  const uids = (s: string) => s.match(/^UID:.*$/gm)
  expect(new Set(uids(text)).size).toBe(180)
  expect(uids(await (await GET(request())).text())).toEqual(uids(text))
})

it('refuses partial calendars on calculation failure', async () => {
  fetchDay.mockResolvedValueOnce(new Response(null, { status: 503 }))
  expect((await GET(request())).status).toBe(503)
})

it('checks revocation and registration before any calculation', async () => {
  vi.mocked(readFeedRegistration).mockResolvedValueOnce({ revoked_at: 1 }).mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('offline'))
  for (const status of [401, 401, 503]) expect((await GET(request())).status).toBe(status)
  expect(fetchDay).not.toHaveBeenCalled()
})

it('never silently substitutes the default city', async () => {
  expect((await GET(request('unknown'))).status).toBe(400)
  expect(fetchDay).not.toHaveBeenCalled()
})
