/**
 * feed_revocations.ts — Per-user iCal feed token revocation list.
 *
 * Strategy: per-user revocation list stored in `panchang_feed_tokens` table.
 * Each issued token gets a row keyed by jti (token ID from the payload).
 * The jti is the only token identifier — no user PII is stored in the token payload.
 * User association (user_id) is stored only in this DB table.
 *
 * Migration 1423 provisions the registry. Runtime requests only read and
 * update registrations. Missing storage must never authorize a subscription.
 */

import { query } from '@/lib/db/client'

// ── Register a newly issued token ─────────────────────────────────────────────

export async function registerFeedToken(opts: {
  user_id: string
  jti: string
  location: string
  issued_at: number
  expires_at: number
}): Promise<void> {
  await query(
    `INSERT INTO public.panchang_feed_tokens (user_id, jti, location, issued_at, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [opts.user_id, opts.jti, opts.location, opts.issued_at, opts.expires_at],
  )
}

// ── Check revocation ──────────────────────────────────────────────────────────

export async function readFeedRegistration(jti: string): Promise<{ revoked_at: number | null } | null> {
  const result = await query<{ revoked_at: number | null }>(
    'SELECT revoked_at FROM public.panchang_feed_tokens WHERE jti = $1', [jti],
  )
  return result.rows[0] ?? null
}

// ── List active tokens for a user ─────────────────────────────────────────────

export interface FeedTokenRecord {
  jti: string
  location: string
  issued_at: number
  expires_at: number
  revoked_at: number | null
}

export async function listUserTokens(user_id: string): Promise<FeedTokenRecord[]> {
  const result = await query<FeedTokenRecord>(
    `SELECT jti, location, issued_at, expires_at, revoked_at
     FROM public.panchang_feed_tokens
     WHERE user_id = $1
     ORDER BY issued_at DESC`,
    [user_id],
  )
  return result.rows
}

// ── Revoke tokens for a user ──────────────────────────────────────────────────

/**
 * Revoke all active tokens for a user.
 * After calling this, all previously-signed feed URLs for the user will return 401.
 */
export async function revokeAllUserTokens(user_id: string): Promise<number> {
  const now = Math.floor(Date.now() / 1000)
  const result = await query(
    `UPDATE public.panchang_feed_tokens
     SET revoked_at = $2
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [user_id, now],
  )
  return result.rowCount ?? 0
}

/**
 * Revoke a specific token by its jti.
 */
export async function revokeToken(user_id: string, jti: string): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000)
  const result = await query(
    `UPDATE public.panchang_feed_tokens
     SET revoked_at = $3
     WHERE user_id = $1 AND jti = $2 AND revoked_at IS NULL`,
    [user_id, jti, now],
  )
  return (result.rowCount ?? 0) > 0
}
