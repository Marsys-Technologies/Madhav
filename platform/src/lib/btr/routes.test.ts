
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as compare } from '@/app/api/btr/compare/route'
import { POST as chart } from '@/app/api/btr/chart/route'

const { getAuth, query } = vi.hoisted(() => ({ getAuth: vi.fn(), query: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth/access-control', () => ({ getServerUserWithProfile: getAuth }))
vi.mock('@/lib/db/client', () => ({ query }))
const id = '3e0b8302-da9a-4ba4-bf32-c7f1a7d3e50a'
const input = {
  kind: 'range', recording: 'reported', zone: 'Asia/Kathmandu',
  first: '2001-02-03T09:50', last: '2001-02-03T10:10', latitude: 27.7, longitude: 85.32,
}

function req(body: unknown) {
  return new Request('http://localhost/api/btr', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  getAuth.mockResolvedValue({ user: { uid: 'guest-a' }, profile: { role: 'guest', status: 'active' } })
})

describe('BTR admission', () => {
  it('blocks an unauthenticated caller before any chart reads', async () => {
    getAuth.mockResolvedValue(null)
    const reply = await chart(req(id))
    expect(reply.status).toBe(401)
    expect(reply.headers.get('cache-control')).toBe('private, no-store')
    expect(query).not.toHaveBeenCalled()
  })

  it('blocks unauthorized chart IDs from both routes', async () => {
    query.mockResolvedValue({ rows: [] })
    expect((await chart(req(id))).status).toBe(404)
    expect((await compare(req({ ...input, chartId: id }))).status).toBe(404)
    expect(query.mock.calls.every(([sql]) => sql.trimStart().startsWith('SELECT'))).toBe(true)
  })

  it('fails closed if access is revoked during a chart read', async () => {
    query.mockResolvedValueOnce({ rows: [{ owner_id: 'guest-b' }] })
      .mockResolvedValueOnce({ rows: [{ permission: 'view' }] })
      .mockResolvedValueOnce({ rows: [] })
    expect((await chart(req(id))).status).toBe(404)
    expect(query.mock.calls[2][0]).toContain("g.permission = 'view'")
  })

  it('rejects extra fields and unsupported payloads', async () => {
    expect((await compare(req({ ...input, event: 'Unexpected field' }))).status).toBe(400)
    expect((await compare(req({ ...input, zone: 'x'.repeat(2100) }))).status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })

  it('revalidates the live profile and strips opaque chart identities before calculation', async () => {
    const oldUrl = process.env.PYTHON_SIDECAR_URL
    const oldKey = process.env.PYTHON_SIDECAR_API_KEY
    vi.stubEnv('PYTHON_SIDECAR_URL', 'http://127.0.0.1:8000')
    vi.stubEnv('PYTHON_SIDECAR_API_KEY', 'fixture-key')
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'unavailable', reason: 'invalid_zone', confidential: 'server only',
    })))
    vi.stubGlobal('fetch', fetch)
    try {
      query.mockResolvedValueOnce({ rows: [{ owner_id: 'guest-a' }] }).mockResolvedValueOnce({ rows: [{ id }] })
      const reply = await compare(req({ ...input, chartId: id }))
      expect(reply.status).toBe(422)
      expect(await reply.json()).toEqual({ reason: 'invalid_zone' })
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(input)
      expect(fetch.mock.calls[0][1].headers['x-api-key']).toBe('fixture-key')
      getAuth.mockResolvedValue({ user: { uid: 'guest-a' }, profile: { role: 'guest', status: 'disabled' } })
      expect((await compare(req(input))).status).toBe(403)
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      expect(process.env.PYTHON_SIDECAR_URL).toBe(oldUrl)
      expect(process.env.PYTHON_SIDECAR_API_KEY).toBe(oldKey)
    }
  })
})
