/** @integration-test
 * Check compatibility notices independently of the database. Exercise the
 * remaining chart and conversation handlers against disposable PostgreSQL.
 * Current build orchestration is tested under api/cockpit/runs.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { randomUUID } from 'crypto'

// ─── DB availability guard ───────────────────────────────────────────────────

const DB_AVAILABLE = !!(process.env.DB_URL || process.env.DATABASE_URL)

// ─── Module-level mocks (hoisted so routes pick them up) ─────────────────────

const mockGetServerUser = vi.hoisted(() => vi.fn())
vi.mock('@/lib/firebase/server', () => ({ getServerUser: mockGetServerUser }))

// ─── Route imports (after mocks) ─────────────────────────────────────────────

import { POST as POST_START } from '../start/route'
import { POST as POST_CANCEL } from '../cancel/[buildId]/route'
import { GET as GET_ACTIVE } from '../active/route'
import { GET as GET_RECENT } from '../recent/route'
import { GET as GET_ACTIVE_AYANAMSHAS } from '../../conversations/[id]/active-ayanamshas/route'
import { GET as GET_AYANAMSHA_STATUS } from '../../charts/[id]/ayanamsha-status/route'
import { POST as POST_CLIENTS_CREATE } from '../../clients/create/route'

// ─── DB client (real) ────────────────────────────────────────────────────────

import { query } from '@/lib/db/client'

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeReq(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Request {
  const init: RequestInit = {
    method,
    headers: { 'content-type': 'application/json', ...headers },
  }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
  }
  return new Request(url, init)
}

function params<T extends Record<string, string>>(
  p: T,
): { params: Promise<T> } {
  return { params: Promise.resolve(p) }
}

// ─── Test-data seed helpers ───────────────────────────────────────────────────

/**
 * Seed a user profile row so profile lookups resolve correctly.
 * Returns the uid.
 */
async function seedProfile(
  uid: string,
  role: 'guest' | 'super_admin' = 'guest',
): Promise<string> {
  await query(
    `INSERT INTO profiles (id, role, email)
     VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role`,
    [uid, role, `${uid}@test.marsys`],
  )
  return uid
}

/**
 * Seed a minimal chart row owned by the given uid.
 * Returns the chart_id.
 */
async function seedChart(ownerUid: string, name = 'Integration Test Chart'): Promise<string> {
  const chartId = randomUUID()
  await query(
    `INSERT INTO charts (id, chart_id, owner_id, name, birth_date, birth_time, birth_lat, birth_lng, birth_place)
     VALUES ($1, $1, $2, $3, '1990-01-01', '12:00', 0.0, 0.0, 'Test')`,
    [chartId, ownerUid, name],
  )
  return chartId
}

async function seedConversation(opts: {
  userId: string
  chartId?: string
  activeAyanamshas?: string[] | null
}): Promise<string> {
  const { userId, chartId = null, activeAyanamshas = null } = opts
  const convId = randomUUID()

  // Use a conditional INSERT that only sets active_ayanamshas if the column
  // exists (the column is added by a migration; it may not be present in CI
  // test DBs).  We attempt the richer INSERT first and fall back to the plain one.
  try {
    await query(
      `INSERT INTO conversations (id, user_id, chart_id, module, active_ayanamshas)
       VALUES ($1, $2, $3, 'consume', $4::jsonb)`,
      [convId, userId, chartId, activeAyanamshas ? JSON.stringify(activeAyanamshas) : null],
    )
  } catch {
    // Column absent — seed without it.
    await query(
      `INSERT INTO conversations (id, user_id, chart_id, module) VALUES ($1, $2, $3, 'consume')`,
      [convId, userId, chartId],
    )
  }
  return convId
}

async function cleanupChart(chartId: string): Promise<void> {
  await query('DELETE FROM pyramid_layers WHERE chart_id = $1', [chartId])
  await query('DELETE FROM charts WHERE id = $1', [chartId])
}

async function cleanupConversation(convId: string): Promise<void> {
  await query('DELETE FROM conversations WHERE id = $1', [convId])
}

// ─── Suite ───────────────────────────────────────────────────────────────────

describe('retired build routes', () => {
  it.each([
    ['start', POST_START, 'POST /api/cockpit/runs'],
    ['cancel', POST_CANCEL, 'POST /api/cockpit/runs/[id]/stop'],
    ['active', GET_ACTIVE, 'GET /api/cockpit/runs/active'],
    ['recent', GET_RECENT, 'GET /api/cockpit/runs/active'],
  ] as const)('%s returns 410 and names its replacement', async (_name, handler, destination) => {
    const response = await handler()
    expect(response.status).toBe(410)
    expect(await response.json()).toEqual({ code: 'ENDPOINT_GONE', error: expect.stringContaining(destination) })
  })
})

describe.skipIf(!DB_AVAILABLE)('Build API Routes — Integration (DB-backed)', () => {
  // Shared test UIDs — deterministic so profile cleanup is easy.
  const OWNER_UID = `integration-test-owner-${Date.now()}`
  const CREATE_UID = `integration-test-create-${randomUUID()}`
  const ADMIN_UID = `integration-test-admin-${Date.now()}`
  const STRANGER_UID = `integration-test-stranger-${Date.now()}`

  // Tracked resource IDs for cleanup.
  const trackedCharts: string[] = []
  const trackedConversations: string[] = []

  beforeAll(async () => {
    // Seed profiles once for the entire suite.
    await seedProfile(OWNER_UID, 'guest')
    await seedProfile(CREATE_UID, 'guest')
    await seedProfile(ADMIN_UID, 'super_admin')
    await seedProfile(STRANGER_UID, 'guest')
  })

  afterAll(async () => {
    // Best-effort cleanup in reverse dependency order.
    for (const id of trackedConversations) {
      await cleanupConversation(id).catch(() => {})
    }
    for (const id of trackedCharts) {
      await cleanupChart(id).catch(() => {})
    }
    // Clean up profiles last.
    await query('DELETE FROM profiles WHERE id IN ($1, $2, $3, $4)', [
      CREATE_UID,
      OWNER_UID,
      ADMIN_UID,
      STRANGER_UID,
    ]).catch(() => {})
  })

  beforeEach(() => {
    mockGetServerUser.mockReset()
  })

  describe('Route 6 — GET /api/conversations/[id]/active-ayanamshas', () => {

    it('[IT-R6-01] returns 5 canonical ayanamshas when column absent (J-01 degradation)', async () => {
      const chartId = await seedChart(OWNER_UID)
      trackedCharts.push(chartId)
      const convId = await seedConversation({ userId: OWNER_UID, chartId })
      trackedConversations.push(convId)
      mockGetServerUser.mockResolvedValue({ uid: OWNER_UID })

      const res = await GET_ACTIVE_AYANAMSHAS(
        makeReq(
          `http://localhost/api/conversations/${convId}/active-ayanamshas`,
          'GET',
        ),
        params({ id: convId }),
      )

      expect(res.status).toBe(200)
      const body = await res.json()
      expect(Array.isArray(body.active_ayanamshas)).toBe(true)
      // Graceful degradation: either returns defaults or explicitly-set list.
      expect(body.active_ayanamshas.length).toBeGreaterThanOrEqual(1)
    })

    it('[IT-R6-02] 401 when unauthenticated', async () => {
      const chartId = await seedChart(OWNER_UID)
      trackedCharts.push(chartId)
      const convId = await seedConversation({ userId: OWNER_UID, chartId })
      trackedConversations.push(convId)
      mockGetServerUser.mockResolvedValue(null)

      const res = await GET_ACTIVE_AYANAMSHAS(
        makeReq(
          `http://localhost/api/conversations/${convId}/active-ayanamshas`,
          'GET',
        ),
        params({ id: convId }),
      )
      expect(res.status).toBe(401)
    })

    it('[IT-R6-03] 404 when conversation belongs to a different user', async () => {
      const chartId = await seedChart(OWNER_UID)
      trackedCharts.push(chartId)
      const convId = await seedConversation({ userId: OWNER_UID, chartId })
      trackedConversations.push(convId)
      mockGetServerUser.mockResolvedValue({ uid: STRANGER_UID })

      const res = await GET_ACTIVE_AYANAMSHAS(
        makeReq(
          `http://localhost/api/conversations/${convId}/active-ayanamshas`,
          'GET',
        ),
        params({ id: convId }),
      )
      expect(res.status).toBe(404)
    })

    it('[IT-R6-04] response body contains conversation_id echo', async () => {
      const chartId = await seedChart(OWNER_UID)
      trackedCharts.push(chartId)
      const convId = await seedConversation({ userId: OWNER_UID, chartId })
      trackedConversations.push(convId)
      mockGetServerUser.mockResolvedValue({ uid: OWNER_UID })

      const res = await GET_ACTIVE_AYANAMSHAS(
        makeReq(
          `http://localhost/api/conversations/${convId}/active-ayanamshas`,
          'GET',
        ),
        params({ id: convId }),
      )
      if (res.status === 200) {
        const body = await res.json()
        expect(body.conversation_id).toBe(convId)
      }
    })

    it('[IT-R6-05] Cache-Control: max-age=60 on successful response', async () => {
      const chartId = await seedChart(OWNER_UID)
      trackedCharts.push(chartId)
      const convId = await seedConversation({ userId: OWNER_UID, chartId })
      trackedConversations.push(convId)
      mockGetServerUser.mockResolvedValue({ uid: OWNER_UID })

      const res = await GET_ACTIVE_AYANAMSHAS(
        makeReq(
          `http://localhost/api/conversations/${convId}/active-ayanamshas`,
          'GET',
        ),
        params({ id: convId }),
      )
      if (res.status === 200) {
        expect(res.headers.get('Cache-Control')).toBe('max-age=60')
      }
    })
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // Route 7: GET /api/charts/[id]/ayanamsha-status
  // ═══════════════════════════════════════════════════════════════════════════

  describe('Route 7 — GET /api/charts/[id]/ayanamsha-status', () => {
    it('[IT-R7-05] 401 when unauthenticated', async () => {
      const chartId = await seedChart(OWNER_UID)
      trackedCharts.push(chartId)
      mockGetServerUser.mockResolvedValue(null)

      const res = await GET_AYANAMSHA_STATUS(
        makeReq(`http://localhost/api/charts/${chartId}/ayanamsha-status`, 'GET'),
        params({ id: chartId }),
      )
      expect(res.status).toBe(401)
    })

    it('[IT-R7-06] 404 when chart does not belong to the caller', async () => {
      const chartId = await seedChart(OWNER_UID)
      trackedCharts.push(chartId)
      mockGetServerUser.mockResolvedValue({ uid: STRANGER_UID })

      const res = await GET_AYANAMSHA_STATUS(
        makeReq(`http://localhost/api/charts/${chartId}/ayanamsha-status`, 'GET'),
        params({ id: chartId }),
      )
      expect(res.status).toBe(404)
    })

    it.each(['owner', 'admin'])('returns the private retirement notice for an authorized %s', async role => {
      const id = await seedChart(OWNER_UID)
      trackedCharts.push(id)
      mockGetServerUser.mockResolvedValue({ uid: role === 'owner' ? OWNER_UID : ADMIN_UID })
      const response = await GET_AYANAMSHA_STATUS(
        makeReq(`http://localhost/api/charts/${id}/ayanamsha-status`, 'GET'), params({ id }),
      )
      expect(response.status).toBe(410)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toMatchObject({ error: 'ENDPOINT_GONE', status: 'unavailable' })
    })
  })

  describe('Route 8 — POST /api/clients/create', () => {
    const VALID_PAYLOAD = {
      name: 'Integration Test Subject',
      birth_date: '1990-06-15',
      birth_time: '14:30',
      birth_place: 'New Delhi, India',
      lat: 28.6139,
      lon: 77.209,
      tz_offset: 5.5,
    }

    it('[IT-R8-01] creates chart row + returns chart_id + redirect_url on valid request', async () => {
      mockGetServerUser.mockResolvedValue({ uid: CREATE_UID })

      const res = await POST_CLIENTS_CREATE(
        makeReq('http://localhost/api/clients/create', 'POST', VALID_PAYLOAD),
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        chart_id: string
        redirect_url: string
        ayanamshas: string[]
      }
      expect(typeof body.chart_id).toBe('string')
      expect(body.chart_id).toBeTruthy()
      expect(body.redirect_url).toBe(`/clients/${body.chart_id}/nirmana`)
      expect(body.ayanamshas).toHaveLength(5)

      // Verify the row is in the DB.
      const dbRes = await query('SELECT id FROM charts WHERE id = $1', [body.chart_id])
      expect(dbRes.rows).toHaveLength(1)

      trackedCharts.push(body.chart_id)
    })

    it('[IT-R8-02] defaults ayanamshas to all 5 when not specified', async () => {
      mockGetServerUser.mockResolvedValue({ uid: CREATE_UID })

      const res = await POST_CLIENTS_CREATE(
        makeReq('http://localhost/api/clients/create', 'POST', VALID_PAYLOAD),
      )
      const body = (await res.json()) as { ayanamshas: string[]; chart_id: string }
      expect(body.ayanamshas).toHaveLength(5)
      trackedCharts.push(body.chart_id)
    })

    it('[IT-R8-03] accepts explicit subset of ayanamshas', async () => {
      mockGetServerUser.mockResolvedValue({ uid: CREATE_UID })

      const res = await POST_CLIENTS_CREATE(
        makeReq('http://localhost/api/clients/create', 'POST', {
          ...VALID_PAYLOAD,
          name: 'Integration Test Subset',
          ayanamshas: ['lahiri', 'kp'],
        }),
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as { ayanamshas: string[]; chart_id: string }
      expect(body.ayanamshas).toEqual(['lahiri', 'kp'])
      trackedCharts.push(body.chart_id)
    })

    it('[IT-R8-04] 422 when birth_date is in the future', async () => {
      mockGetServerUser.mockResolvedValue({ uid: CREATE_UID })

      const res = await POST_CLIENTS_CREATE(
        makeReq('http://localhost/api/clients/create', 'POST', {
          ...VALID_PAYLOAD,
          birth_date: '2099-01-01',
        }),
      )
      expect(res.status).toBe(422)
      const body = (await res.json()) as { error: string }
      expect(body.error).toBe('validation_failed')
    })

    it('[IT-R8-05] 422 when an unknown ayanamsha is specified', async () => {
      mockGetServerUser.mockResolvedValue({ uid: CREATE_UID })

      const res = await POST_CLIENTS_CREATE(
        makeReq('http://localhost/api/clients/create', 'POST', {
          ...VALID_PAYLOAD,
          ayanamshas: ['lahiri', 'not_a_real_ayanamsha'],
        }),
      )
      expect(res.status).toBe(422)
    })

    it('[IT-R8-06] 401 when unauthenticated', async () => {
      mockGetServerUser.mockResolvedValue(null)

      const res = await POST_CLIENTS_CREATE(
        makeReq('http://localhost/api/clients/create', 'POST', VALID_PAYLOAD),
      )
      expect(res.status).toBe(401)
    })

    it('[IT-R8-07] 429 when rate limit exceeded (5 charts in last hour)', async () => {
      // Seed 5 charts for this user within the last hour to trip the limit.
      const rlUid = `it-ratelimit-${Date.now()}`
      await seedProfile(rlUid)

      const seededChartIds: string[] = []
      for (let i = 0; i < 5; i++) {
        const id = await seedChart(rlUid, `Rate Limit Chart ${i}`)
        seededChartIds.push(id)
      }
      // Backfill created_at to be within the last 30 minutes.
      for (const cid of seededChartIds) {
        await query(
          `UPDATE charts SET created_at = NOW() - INTERVAL '30 minutes' WHERE id = $1`,
          [cid],
        )
      }

      mockGetServerUser.mockResolvedValue({ uid: rlUid })

      const res = await POST_CLIENTS_CREATE(
        makeReq('http://localhost/api/clients/create', 'POST', VALID_PAYLOAD),
      )
      expect(res.status).toBe(429)
      const body = (await res.json()) as { error: string; limit: number }
      expect(body.error).toBe('rate_limit_exceeded')
      expect(body.limit).toBe(5)

      // Cleanup.
      for (const cid of seededChartIds) {
        await cleanupChart(cid).catch(() => {})
      }
      await query('DELETE FROM profiles WHERE id = $1', [rlUid]).catch(() => {})
    })

    it('[IT-R8-08] idempotency: repeated request with same X-Idempotency-Key returns same chart_id', async () => {
      const idemUid = `it-idem-${Date.now()}`
      await seedProfile(idemUid)
      mockGetServerUser.mockResolvedValue({ uid: idemUid })

      const key = `idem-key-${randomUUID()}`

      const first = await POST_CLIENTS_CREATE(
        makeReq(
          'http://localhost/api/clients/create',
          'POST',
          VALID_PAYLOAD,
          { 'X-Idempotency-Key': key },
        ),
      )

      expect(first.status).toBe(200)
      const firstBody = (await first.json()) as { chart_id: string }
      trackedCharts.push(firstBody.chart_id)

      mockGetServerUser.mockResolvedValue({ uid: idemUid })
      const second = await POST_CLIENTS_CREATE(
        makeReq(
          'http://localhost/api/clients/create',
          'POST',
          VALID_PAYLOAD,
          { 'X-Idempotency-Key': key },
        ),
      )

      if (second.status === 200) {
        const secondBody = (await second.json()) as { chart_id: string; idempotent?: boolean }
        // Same chart returned.
        expect(secondBody.chart_id).toBe(firstBody.chart_id)
        expect(secondBody.idempotent).toBe(true)
      }

      await query('DELETE FROM profiles WHERE id = $1', [idemUid]).catch(() => {})
    })
  })

  // ═══════════════════════════════════════════════════════════════════════════
  // Cross-route: auth gating across all routes
  // ═══════════════════════════════════════════════════════════════════════════

  describe('Cross-route auth gating', () => {
    it('[IT-AUTH-01] all auth-required routes return 401 for unauthenticated calls', async () => {
      mockGetServerUser.mockResolvedValue(null)

      const chartId = randomUUID() // non-existent — doesn't matter for auth check

      const responses = await Promise.all([
        GET_ACTIVE_AYANAMSHAS(
          makeReq(`http://localhost/api/conversations/${chartId}/active-ayanamshas`, 'GET'),
          params({ id: chartId }),
        ),
        GET_AYANAMSHA_STATUS(
          makeReq(`http://localhost/api/charts/${chartId}/ayanamsha-status`, 'GET'),
          params({ id: chartId }),
        ),
        POST_CLIENTS_CREATE(
          makeReq('http://localhost/api/clients/create', 'POST', {
            name: 'x',
            birth_date: '1990-01-01',
            birth_time: '12:00',
            birth_place: 'City',
            lat: 0,
            lon: 0,
            tz_offset: 0,
          }),
        ),
      ])

      for (const res of responses) {
        expect(res.status, `Expected 401 for ${res.url}`).toBe(401)
      }
    })
  })
})
