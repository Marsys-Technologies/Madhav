/**
 * temporal_activation_wp13e.integration.test.ts — WP-1.3(e) live-DB proof.
 *
 * Runs against the real kala_activation table (no mocks). Proves, on Abhinandan
 * (dated activation rows at Lahiri):
 *   - returned date fields are plain 'YYYY-MM-DD' strings with NO timezone shift
 *     (the raw-JS-Date serialization bug rendered 1964-01-22 as "1964-01-21T18:30:00.000Z");
 *   - ROUND-TRIP: the returned activation_start string, fed back as as_of, returns
 *     that window (start <= as_of <= end) — proving point-in-time genuinely works;
 *   - the native chart has source coverage, with PENDING-W3 / awaiting_activation_dates
 *     disclosure only when its rows are undated (R-45).
 *
 * Run with: INTEGRATION=true vitest run \
 *   src/lib/retrieval/registry/layers/L3_kala/temporal_activation_wp13e.integration.test.ts
 */
import { describe, it, expect } from 'vitest'

const INTEGRATION = process.env.INTEGRATION === 'true'
const describeIf = INTEGRATION ? describe : describe.skip

const NATIVE = '482012f1-710e-4a25-994a-93821f5871aa'
const ABHINANDAN = '1c826d5a-41cb-4450-b4dc-59d440e5f75a'
const LAHIRI = 'lahiri_chitrapaksha'
// More than 1,000 Lahiri rows overlap this month. Exercise a full page and
// the date boundary without sorting the chart's entire lifetime twice.
const DATED_PAGE = { chart_id: ABHINANDAN, ayanamsha_id: LAHIRI, date_from: '1985-03-01', date_to: '1985-04-01', top_k: 50 }
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

type Handler = (a: Record<string, unknown>, c?: unknown) => Promise<{ content: Record<string, unknown>; is_error?: boolean }>

async function handler(): Promise<Handler> {
  const { queryTemporalActivationCapability } = await import('./query_temporal_activation')
  return queryTemporalActivationCapability.handler as Handler
}

describeIf('WP-1.3(e) live-DB — returned dates are YYYY-MM-DD (no TZ shift)', () => {
  it('every returned activation_start/end/peak is a plain calendar-date string', async () => {
    const h = await handler()
    const res = await h(DATED_PAGE)
    expect(res.is_error, String(res.content['error'] ?? '')).toBe(false)
    const acts = res.content['activations'] as Array<Record<string, unknown>>
    expect(acts).toHaveLength(DATED_PAGE.top_k)
    for (const a of acts) {
      if (a['activation_start'] != null) expect(String(a['activation_start'])).toMatch(ISO_DATE)
      if (a['activation_end'] != null) expect(String(a['activation_end'])).toMatch(ISO_DATE)
      if (a['activation_peak_date'] != null) expect(String(a['activation_peak_date'])).toMatch(ISO_DATE)
      // explicitly assert the old TZ-shifted timestamp form is gone
      expect(String(a['activation_start'])).not.toMatch(/T\d\d:\d\d/)
    }
  })
})

describeIf('WP-1.3(e) live-DB — as_of round-trip on a real returned date', () => {
  it('a returned start date, fed back as as_of, returns a window that brackets it', async () => {
    const h = await handler()
    const seed = await h(DATED_PAGE)
    expect(seed.is_error, String(seed.content['error'] ?? '')).toBe(false)
    const acts = seed.content['activations'] as Array<Record<string, unknown>>
    const withStart = acts.find(a => a['activation_start'] != null)!
    const startStr = String(withStart['activation_start'])
    expect(startStr).toMatch(ISO_DATE)

    // Round-trip: point-in-time query AT the returned start date.
    const res = await h({ chart_id: ABHINANDAN, ayanamsha_id: LAHIRI, as_of: startStr })
    expect(res.is_error, String(res.content['error'] ?? '')).toBe(false)
    const df = res.content['date_filter'] as Record<string, unknown>
    expect(df['mode']).toBe('point_in_time')
    expect(df['as_of']).toBe(startStr)

    const hits = res.content['activations'] as Array<Record<string, unknown>>
    expect(hits.length).toBeGreaterThan(0)
    // every returned window must actually bracket the instant
    for (const w of hits) {
      expect(String(w['activation_start']) <= startStr).toBe(true)
      expect(String(w['activation_end']) >= startStr).toBe(true)
    }
  })
})

describeIf('WP-1.3(e) live-DB — native coverage and PENDING-W3 disclosure (R-45)', () => {
  it('requires native Lahiri activation rows and reports pending dates only for an undated source', async () => {
    const { query } = await import('@/lib/db/client')
    const { rows: [source] } = await query<{ total: number; dated: number; matching: number }>(
      `SELECT COUNT(*)::int AS total, COUNT(activation_start)::int AS dated,
              COUNT(*) FILTER (WHERE activation_end >= '2020-01-01' AND activation_start <= '2030-01-01')::int AS matching
       FROM kala_activation WHERE chart_id = $1 AND ayanamsha_id = $2`, [NATIVE, LAHIRI],
    )
    const h = await handler()
    const res = await h({ chart_id: NATIVE, ayanamsha_id: LAHIRI, date_from: '2020-01-01', date_to: '2030-01-01', top_k: 50 })
    expect(res.is_error).toBe(false)
    expect(res.content['total_matching']).toBe(source.matching)
    expect(res.content['activation_count']).toBe(Math.min(50, source.matching))
    if (source.total === 0) {
      expect(res.content['awaiting_activation_dates']).toBe(false)
      expect(res.content['empty_reason']).toMatch(/No activation rows exist/)
    }
    expect(source.total, 'Native Lahiri kala_activation has no source rows').toBeGreaterThan(0)
    expect(res.content['awaiting_activation_dates']).toBe(source.dated === 0)
    if (source.dated === 0) {
      expect(res.content['activation_count']).toBe(0)
      expect(res.content['empty_reason']).toMatch(/PENDING-W3/)
      expect(res.content['empty_reason']).toMatch(/WP-2\.1/)
    }
  })
})
