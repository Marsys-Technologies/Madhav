
import 'server-only'

import { NextResponse } from 'next/server'
import type { getServerUserWithProfile } from '@/lib/auth/access-control'
import { authorizeChartAccess } from '@/lib/auth/authorizeChartAccess'
import { query } from '@/lib/db/client'
import { BoundedRateLimiter } from '@/lib/security/bounded_rate_limiter'
import type { ChartSource } from './contract'

const limiter = new BoundedRateLimiter({ limit: 12, windowMs: 60_000, maxEntries: 4096 })
const headers = { 'Cache-Control': 'private, no-store' }

export function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers })
}

export function admission(request: Request, auth: Awaited<ReturnType<typeof getServerUserWithProfile>>) {
  if (process.env.BTR_DISABLED === 'true') return reply({ reason: 'disabled' }, 503)
  if (request.headers.get('sec-fetch-site') === 'cross-site') return reply({ reason: 'forbidden' }, 403)
  if (!auth) return reply({ reason: 'unauthorized' }, 401)
  if (auth.profile.status !== 'active') return reply({ reason: 'forbidden' }, 403)
  if (!limiter.check(auth.user.uid).allowed) return reply({ reason: 'busy' }, 429)
  return { uid: auth.user.uid, role: auth.profile.role }
}

type Principal = Exclude<Awaited<ReturnType<typeof admission>>, NextResponse>

export async function listSources(principal: Principal) {
  const { rows } = await query<{ id: string; name: string | null }>(`
    SELECT c.id, c.name FROM charts c
    WHERE $2::boolean OR c.owner_id = $1 OR EXISTS (
      SELECT FROM chart_grants g WHERE g.chart_id = c.id AND g.principal_id = $1 AND g.permission = 'view'
    )
    ORDER BY c.name NULLS LAST, c.id
  `, [principal.uid, principal.role === 'super_admin'])
  return rows
}

export async function readSource(principal: Principal, id: string): Promise<ChartSource | undefined> {
  const permission = await authorizeChartAccess({ principal, chartId: id, db: { query } })
  if (permission === 'deny') return
  // Read under the same owner/grant predicate so a revocation between the
  // authorization check and the subsequent SELECT cannot expose the source.
  const { rows } = await query<ChartSource>(`
    SELECT c.id, c.name, c.birth_date::text AS date, c.birth_time::text AS time,
           c.birth_place AS place, c.birth_lat::float8 AS latitude, c.birth_lng::float8 AS longitude,
           c.timezone_id AS zone
    FROM charts c
    WHERE c.id = $1 AND (
      $3::boolean OR c.owner_id = $2 OR EXISTS (
        SELECT FROM chart_grants g
        WHERE g.chart_id = c.id AND g.principal_id = $2 AND g.permission = 'view'
      )
    )
  `, [id, principal.uid, principal.role === 'super_admin'])
  return rows[0]
}

export async function readJson(request: Request | Response, maximum: number): Promise<unknown> {
  const reader = request.body?.getReader()
  if (!reader) throw new TypeError('Missing body')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let count = 0
  let text = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      count += chunk.value.length
      if (count > maximum) throw new RangeError('Body too large')
      text += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
