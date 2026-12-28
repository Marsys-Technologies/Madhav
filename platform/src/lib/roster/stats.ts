import 'server-only'
import { query } from '@/lib/db/client'

/** Operator only. All actors, one count per authorised chart, India calendar day. */
export async function fetchConsumedTodayCount(chartIds: string[]): Promise<number | null> {
  if (chartIds.length === 0) return 0
  try {
    const result = await query<{ count: string }>(
      `SELECT COUNT(DISTINCT chart_id)::text AS count
       FROM conversations
       WHERE module = 'consume'
         AND chart_id = ANY($1::uuid[])
         AND created_at >= ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date::timestamp AT TIME ZONE 'Asia/Kolkata')
         AND created_at < (((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`,
      [chartIds]
    )
    const count = Number(result.rows[0]?.count)
    return Number.isSafeInteger(count) && count >= 0 ? count : null
  } catch {
    // Optional aggregate. Absence cannot be represented as a truthful zero.
    return null
  }
}
