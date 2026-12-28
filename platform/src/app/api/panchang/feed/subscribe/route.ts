/**
 * POST /api/panchang/feed/subscribe
 *
 * Generates a signed iCal feed URL for the current user.
 *
 * Body: { location: string; personalise?: boolean; chart_id?: string }
 *
 * Returns: { feed_url: string; expires_at: number; jti: string }
 *   - feed_url: the full subscribable URL (no PII — token only carries location + hash)
 *   - expires_at: unix timestamp (90 days from now)
 *   - jti: the registration identifier (for revocation reference in the token list)
 *
 * Auth-gated: requires Firebase session.
 *
 * Phase: 4C-7 (Item 6)
 */

import { NextRequest, NextResponse } from 'next/server'
import { createHash, randomBytes } from 'crypto'
import { getServerUser } from '@/lib/firebase/server'
import { res } from '@/lib/errors'
import {
  signFeedToken,
  makeFeedTokenExpiry,
  type FeedTokenPayload,
} from '@/lib/security/sign_url'
import { feedLocation } from '@/lib/panchang/locations'
import { registerFeedToken } from '@/lib/panchang/feed_revocations'

function configuredOrigin(): string | null {
  try {
    const app = new URL(process.env.APP_URL ?? '')
    if (app.username || app.password) return null
    if (app.protocol === 'https:') return app.origin
    if (app.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(app.hostname)) return app.origin
  } catch {
    return null
  }
  return null
}

interface SubscribeBody {
  location?: string
  personalise?: boolean
  chart_id?: string
}

export async function POST(request: NextRequest) {
  const user = await getServerUser()
  if (!user) return res.unauthenticated()

  let body: SubscribeBody
  try {
    body = (await request.json()) as SubscribeBody
  } catch {
    return res.badRequest('Invalid request body')
  }

  if (!body || typeof body !== 'object' || (body.location != null && typeof body.location !== 'string')) {
    return res.badRequest('Invalid location')
  }
  const location = feedLocation(body.location ?? 'bhubaneswar')?.id
  if (!location) return res.badRequest('Select a preset city to subscribe')
  const expires_at = makeFeedTokenExpiry()
  const issued_at = Math.floor(Date.now() / 1000)

  // Generate a random token ID (jti) — no PII in the token payload
  const jti = randomBytes(16).toString('hex')

  // If personalise + chart_id provided, hash the chart_id (never store/expose raw)
  let personalise: string | undefined
  if (body.personalise && typeof body.chart_id === 'string' && body.chart_id) {
    personalise = createHash('sha256').update(body.chart_id).digest('hex').slice(0, 16)
  }

  // Token payload: NO user_id, NO chart_id — only jti + location + optional hash
  const tokenPayload: FeedTokenPayload = {
    jti,
    location,
    issued_at,
    expires_at,
    ...(personalise ? { personalise } : {}),
  }

  const origin = configuredOrigin()
  if (!origin) return res.internal('Calendar subscription is unavailable')
  let token: string
  try {
    token = signFeedToken(tokenPayload)
  } catch {
    return res.internal('Calendar subscription is unavailable')
  }

  // Register in DB: user_id stored only here (not in token)
  try {
    await registerFeedToken({
      user_id: user.uid,
      jti,
      location,
      issued_at,
      expires_at,
    })
  } catch {
    return res.internal('Could not register calendar subscription')
  }

  const feedUrl = `${origin}/api/panchang/feed.ics?token=${encodeURIComponent(token)}`

  return NextResponse.json(
    {
      feed_url: feedUrl,
      expires_at,
      jti,
    },
    { status: 200, headers: { 'Cache-Control': 'private, no-store' } },
  )
}
