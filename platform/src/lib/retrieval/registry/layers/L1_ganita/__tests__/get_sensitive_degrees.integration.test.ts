/**
 * get_sensitive_degrees.integration.test.ts — F-B14 (L1_W1_ANALYSIS_BATCH_B.md, MUST, §N.6
 * item 1), live-DB regression pin.
 *
 * The tool's SELECT list omitted `verification_pass_status`, so 225 `single` + 50
 * `pending_w3_verification` + 60 `two_pass_verified` `chart_facts` rows were served as one
 * undifferentiated flat array — a caller had no way to tell a two-pass-confirmed sensitive
 * degree from a single-pass one. Pins the fix: every served row now carries
 * `verification_pass_status`, and the response discloses `tier_breakdown` +
 * `unverified_rows_in_page` for the page — without dropping or hiding any row (B.10).
 *
 * Run with: INTEGRATION=true vitest run src/lib/retrieval/registry/layers/L1_ganita/__tests__/get_sensitive_degrees.integration.test.ts
 */
import { describe, it, expect } from 'vitest'
import { getSensitiveDegreesCapability } from '../get_sensitive_degrees'

const INTEGRATION = process.env.INTEGRATION === 'true'
const NATIVE_CHART_ID = '482012f1-710e-4a25-994a-93821f5871aa'

const describeIf = INTEGRATION ? describe : describe.skip

describeIf('get_sensitive_degrees (marsys://tool/L1/get_sensitive_degrees) — F-B14 tier disclosure, live DB', () => {
  it(`[${NATIVE_CHART_ID}] every served row carries verification_pass_status`, async () => {
    const result = await getSensitiveDegreesCapability.handler({
      chart_id: NATIVE_CHART_ID,
      ayanamsha_id: 'lahiri_chitrapaksha',
      limit: 200,
    }, undefined)

    expect(result.is_error).toBe(false)
    const content = result.content as Record<string, unknown>
    const rows = content['rows'] as Array<Record<string, unknown>>
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) {
      expect(r['verification_pass_status']).toBeDefined()
      expect(r['verification_pass_status']).not.toBeNull()
    }
  })

  it(`[${NATIVE_CHART_ID}] tier_breakdown sums to the page's row count, and unverified_rows_in_page excludes only two_pass_verified`, async () => {
    const result = await getSensitiveDegreesCapability.handler({
      chart_id: NATIVE_CHART_ID,
      ayanamsha_id: 'lahiri_chitrapaksha',
      limit: 200,
    }, undefined)

    expect(result.is_error).toBe(false)
    const content = result.content as Record<string, unknown>
    const rows = content['rows'] as Array<Record<string, unknown>>
    const tierBreakdown = content['tier_breakdown'] as Record<string, number>
    const unverified = content['unverified_rows_in_page'] as number

    const tierSum = Object.values(tierBreakdown).reduce((a, b) => a + b, 0)
    expect(tierSum).toBe(rows.length)

    const expectedUnverified = rows.filter(r => r['verification_pass_status'] !== 'two_pass_verified').length
    expect(unverified).toBe(expectedUnverified)
    expect(unverified).toBeGreaterThan(0)
  })

  it(`[${NATIVE_CHART_ID}] preserves all sensitive-degree and Yogi tiers from chart_facts`, async () => {
    const { query } = await import('@/lib/db/client')
    const { rows: source } = await query<{ fact_id: string; fact_category: string; verification_pass_status: string }>(
      `SELECT fact_id, fact_category, verification_pass_status FROM chart_facts
       WHERE chart_id = $1 AND ayanamsha_id = 'lahiri_chitrapaksha'
         AND fact_category IN ('sensitive_point_yogi', 'sensitive_degree_check')`,
      [NATIVE_CHART_ID],
    )
    expect(source.filter(r => r.fact_category === 'sensitive_point_yogi')).toHaveLength(12)
    expect(source.filter(r => r.fact_category === 'sensitive_degree_check')).toHaveLength(55)
    const result = await getSensitiveDegreesCapability.handler({
      chart_id: NATIVE_CHART_ID, ayanamsha_id: 'lahiri_chitrapaksha', limit: 200,
    }, undefined)
    expect(result.is_error).toBe(false)
    const rows = (result.content as Record<string, unknown>)['rows'] as Array<Record<string, unknown>>
    expect(rows).toHaveLength(source.length)
    expect(rows).toEqual(expect.arrayContaining(source.map(row => expect.objectContaining(row))))
  })

  it(`[${NATIVE_CHART_ID}] discloses the current single-pass YOGI facts without upgrading them`, async () => {
    const result = await getSensitiveDegreesCapability.handler({
      chart_id: NATIVE_CHART_ID, ayanamsha_id: 'lahiri_chitrapaksha', subject: 'YOGI', limit: 200,
    }, undefined)
    expect(result.is_error).toBe(false)
    const content = result.content as Record<string, unknown>
    expect(content['tier_breakdown']).toEqual({ single: 4 })
    expect(content['unverified_rows_in_page']).toBe(4)
    expect(content['unverified_note']).toContain('4 of 4')
  })
})
