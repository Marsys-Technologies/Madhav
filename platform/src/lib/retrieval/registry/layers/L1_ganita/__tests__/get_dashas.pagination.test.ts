import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }))
vi.mock('@/lib/db/client', () => ({ query: queryMock }))

import { getDashasCapability } from '../get_dashas'

const CHART_ID = '482012f1-710e-4a25-994a-93821f5871aa'

function dasha(id: string) {
  return {
    dasha_row_id: id,
    system_id: 'vimshottari',
    ayanamsha_id: 'lahiri_chitrapaksha',
    start_date: '2000-01-01',
    start_iso: `2000-01-0${id.charCodeAt(0) - 96}T00:00:00.000Z`,
  }
}

function args(overrides: Record<string, unknown> = {}) {
  return {
    chart_id: CHART_ID,
    limit: 2,
    fields: 'all',
    window_start: '2000-01-01',
    window_end: '2100-01-01',
    ...overrides,
  }
}

function mockBuildPages(state: {
  eligibleBuild: string | null
  replacementInProgress?: boolean
  unreceiptedTerminalRun?: 'completed' | 'error' | null
  terminalRunEndedAfterReceipt?: boolean
  unrelatedCompletedBuild?: string | null
  rowsByBuild: Record<string, readonly Record<string, unknown>[]>
}) {
  const pageCalls: Array<{ params: readonly unknown[]; sql: string }> = []
  const natalCalls: Array<{ params: readonly unknown[]; sql: string }> = []
  queryMock.mockImplementation((sql: string, params: unknown[] = []) => {
    if (typeof sql !== 'string') return Promise.resolve({ rows: [] })
    if (sql.includes('replacement_fence AS')) {
      const normalizedSql = sql.replace(/\s+/g, ' ')
      const buildId = state.eligibleBuild
      const offset = Number(params[2])
      const fetchLimit = Number(params[1])
      const terminalRunIsFenced = Boolean(state.unreceiptedTerminalRun && state.terminalRunEndedAfterReceipt)
        && normalizedSql.includes('COALESCE(fenced_asset.ended_at, fenced_run.ended_at) IS NULL OR COALESCE(fenced_asset.ended_at, fenced_run.ended_at) >= eligible.observed_at')
        && normalizedSql.includes('proven_receipt.build_id = fenced_run.id')
      pageCalls.push({ sql, params })
      return Promise.resolve({ rows: [{
        replacement_in_progress: state.replacementInProgress ?? terminalRunIsFenced,
        eligible_build_id: buildId,
        rows: buildId ? (state.rowsByBuild[buildId] ?? []).slice(offset, offset + fetchLimit) : [],
      }] })
    }
    if (sql.includes('FROM asset_provenance_receipts receipt') && sql.includes('AS rows_build_id')) {
      // Served-generation resolver: the natal strength facts are written by ga_vargas under
      // its own run, which is not the ga_dashas run.
      return Promise.resolve({ rows: [{
        asset_id: 'ga_vargas', partition_key: '__whole_asset__', receipt_version: 'v1',
        receipt_build_id: 'build-vargas', rows_build_id: 'build-vargas', receipt_state: 'proven',
        freshness_state: 'fresh', output_digest_spec_sha256: 'a'.repeat(64), spec_active: true,
        receipt_run_state: 'completed', receipt_asset_present: true, receipt_disposition: 'build',
        observed_at: '2026-09-07T00:00:00Z',
      }] })
    }
    if (sql.includes('FROM chart_facts')) {
      natalCalls.push({ sql, params })
      return Promise.resolve({ rows: [{
        ayanamsha_id: 'lahiri_chitrapaksha', fact_subject: 'D1_VEN',
        dignity_state: 'own', shadbala_rupa: null,
      }] })
    }
    if (sql.startsWith('SELECT MAX(level_n)')) return Promise.resolve({ rows: [{ max_level: 3 }] })
    throw new Error(`unexpected query: ${sql}`)
  })
  return { pageCalls, natalCalls }
}

const signingEnvironment = {
  INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT_KID: 'inquiry-v1',
  INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT: Buffer.alloc(32, 7).toString('base64url'),
}
const originalSigningEnvironment = {
  currentKid: process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT_KID,
  current: process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT,
  previousKid: process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS_KID,
  previous: process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS,
}

function setSigningEnvironment(overrides: Record<string, string | undefined> = {}) {
  process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT_KID = overrides.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT_KID ?? signingEnvironment.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT_KID
  process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT = overrides.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT ?? signingEnvironment.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT
  if (overrides.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS_KID === undefined) delete process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS_KID
  else process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS_KID = overrides.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS_KID
  if (overrides.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS === undefined) delete process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS
  else process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS = overrides.INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS
}

function tamperCursor(cursor: string, mutate: (payload: Record<string, unknown>) => void): string {
  const [kid, encoded, signature] = cursor.split('.')
  const payload = JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8')) as Record<string, unknown>
  mutate(payload)
  return `${kid}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${signature}`
}

function restoreSigningEnvironment() {
  for (const [name, value] of Object.entries({
    INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT_KID: originalSigningEnvironment.currentKid,
    INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT: originalSigningEnvironment.current,
    INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS_KID: originalSigningEnvironment.previousKid,
    INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS: originalSigningEnvironment.previous,
  })) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

describe('get_dashas build-pinned cursor pagination', () => {
  beforeEach(() => {
    queryMock.mockReset()
    setSigningEnvironment()
  })
  afterEach(restoreSigningEnvironment)

  it('pins first, middle, and final pages to one completed build without duplicate progression', async () => {
    const state = {
      eligibleBuild: 'build-a',
      rowsByBuild: { 'build-a': [dasha('a'), dasha('b'), dasha('c'), dasha('d'), dasha('e')] },
    }
    const database = mockBuildPages(state)

    const first = (await getDashasCapability.handler(args(), undefined)).content as Record<string, unknown>
    const middle = (await getDashasCapability.handler(args({ page_cursor: first.next_page_cursor }), undefined)).content as Record<string, unknown>
    const final = (await getDashasCapability.handler(args({ page_cursor: middle.next_page_cursor }), undefined)).content as Record<string, unknown>
    const served = [first, middle, final].flatMap((content) => (content.rows as Array<Record<string, unknown>>).map((row) => row.dasha_row_id))

    expect(served).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(new Set(served).size).toBe(served.length)
    expect([first.more_available, middle.more_available, final.more_available]).toEqual([true, true, false])
    expect([first.next_offset, middle.next_offset, final.next_offset]).toEqual([2, 4, null])
    expect([first.next_page_cursor, middle.next_page_cursor, final.next_page_cursor]).toEqual([expect.any(String), expect.any(String), null])
    expect(database.pageCalls.map((call) => call.params[2])).toEqual([0, 2, 4])
    expect(database.pageCalls.every((call) => call.sql.includes('asset_provenance_receipts') && call.sql.includes('asset_freshness') && call.sql.includes('eligible_receipt'))).toBe(true)
    expect(database.pageCalls[0]?.params).toEqual(expect.arrayContaining([
      'ga_dashas',
      '573e8aa1a0298d6626784b5ff540c004fd4d2298b6b47d2980a447acdc193d14',
    ]))
  })

  it('marks a first-page empty filter as exhausted only after confirming the active build snapshot', async () => {
    mockBuildPages({ eligibleBuild: 'build-a', rowsByBuild: { 'build-a': [] } })

    const result = await getDashasCapability.handler(args(), undefined)

    expect(result).toMatchObject({
      is_error: false,
      content: { build_id: 'build-a', rows: [], total: 0, more_available: false, next_page_cursor: null },
    })
  })

  it('rejects a child result whose fresh dasha receipt does not match the caller-selected judgment build', async () => {
    const database = mockBuildPages({
      eligibleBuild: 'build-dashas',
      rowsByBuild: { 'build-dashas': [dasha('a')] },
    })

    const result = await getDashasCapability.handler(
      args({ build_id: 'build-judgment' }),
      undefined,
    )

    expect(result).toMatchObject({
      is_error: true,
      content: {
        code: 'ga_dashas_build_mismatch',
        expected_build_id: 'build-judgment',
        active_build_id: 'build-dashas',
        rows: [],
      },
    })
    expect(database.pageCalls).toHaveLength(1)
    expect(queryMock).toHaveBeenCalledTimes(1) // no natal enrichment or secondary count after mismatch
  })

  it('fences serve-time natal dignity and shadbala enrichment to the served build set, not the dasha run', async () => {
    const row = { ...dasha('a'), lord_graha: 'Venus' }
    const database = mockBuildPages({
      eligibleBuild: 'build-a',
      rowsByBuild: { 'build-a': [row] },
    })

    const result = await getDashasCapability.handler(args({ build_id: 'build-a' }), undefined)

    expect(result.is_error).toBe(false)
    expect(database.natalCalls).toHaveLength(1)
    expect(database.natalCalls[0]?.sql).toContain('build_id = ANY($5::uuid[])')
    expect(database.natalCalls[0]?.sql).not.toContain('build_id = $5::uuid')
    expect(database.natalCalls[0]?.params.at(-1)).toEqual(['build-vargas'])
  })

  // R3 boundary ("explicit-empty build-fence semantics"): the native ruling names this exact
  // enrichment as the display-only counterpart to the evidentiary leaf-tool refusal tests —
  // when the served generation resolves to zero build ids, binding
  // `build_id = ANY($5::uuid[])` to `[]` would silently match zero rows and look identical to
  // "this graha genuinely has no dignity/shadbala facts". The fix must skip that query
  // entirely and disclose the real reason via `natal_condition_source`, never claim
  // 're-derived@serve' for a pass that never ran.
  it('discloses (never silently claims re-derived) when the served generation resolves to zero build ids', async () => {
    const row = { ...dasha('a'), lord_graha: 'Venus' }
    const pageCalls: Array<{ params: readonly unknown[]; sql: string }> = []
    const natalCalls: Array<{ params: readonly unknown[]; sql: string }> = []
    queryMock.mockImplementation((sql: string, params: unknown[] = []) => {
      if (typeof sql !== 'string') return Promise.resolve({ rows: [] })
      if (sql.includes('replacement_fence AS')) {
        pageCalls.push({ sql, params })
        return Promise.resolve({ rows: [{
          replacement_in_progress: false,
          eligible_build_id: 'build-a',
          rows: [row],
        }] })
      }
      if (sql.includes('FROM asset_provenance_receipts receipt') && sql.includes('AS rows_build_id')) {
        // No receipt resolves for this chart — served_build_ids comes back empty, distinct
        // from a resolution error (that path is covered by the "resolution failed" branch).
        return Promise.resolve({ rows: [] })
      }
      if (sql.includes('FROM chart_facts')) {
        natalCalls.push({ sql, params })
        return Promise.resolve({ rows: [{
          ayanamsha_id: 'lahiri_chitrapaksha', fact_subject: 'D1_VEN',
          dignity_state: 'own', shadbala_rupa: null,
        }] })
      }
      if (sql.startsWith('SELECT MAX(level_n)')) return Promise.resolve({ rows: [{ max_level: 3 }] })
      throw new Error(`unexpected query: ${sql}`)
    })

    const result = await getDashasCapability.handler(args({ build_id: 'build-a' }), undefined)
    const content = result.content as Record<string, unknown>

    expect(result.is_error).toBe(false)
    // The natal chart_facts re-derivation query must never run against an empty build fence.
    expect(natalCalls).toHaveLength(0)
    const servedRow = (content.rows as Array<Record<string, unknown>>)[0]!
    expect(servedRow['lord_natal_dignity_d1']).toBeNull()
    expect(servedRow['lord_natal_shadbala_total']).toBeNull()
    expect(servedRow['natal_condition_source']).toBe('unavailable:no_served_generation')
    expect(servedRow['natal_condition_source']).not.toBe('chart_facts:re-derived@serve (WP-1.8/R-43)')
    // Independent review finding: the envelope-level `natal_condition_provenance` marker
    // (emitted once per response, distinct from each row's own `natal_condition_source`) had
    // been left as a hardcoded literal, so a budget-constrained caller reading only the
    // envelope would see a false "successfully re-derived" claim even though every row was
    // actually unavailable. It must track the same real state as the per-row field.
    expect(content['natal_condition_provenance']).toBe('unavailable:no_served_generation')
    expect(content['natal_condition_provenance']).not.toBe('chart_facts:re-derived@serve (WP-1.8/R-43)')
  })

  it('discloses unresolved_assets and withheld_builds in natal_condition_cause when receipts are withheld', async () => {
    const row = {
      ...dasha('a'), lord_graha: 'Venus', level_n: 1, end_date: '2019-12-31',
      citation_ref: 'citation', verification_pass_status: 'single', lord_natal_sign: 'Libra',
    }
    queryMock.mockImplementation((sql: string) => {
      if (typeof sql !== 'string') return Promise.resolve({ rows: [] })
      if (sql.includes('replacement_fence AS')) {
        return Promise.resolve({ rows: [{
          replacement_in_progress: false,
          eligible_build_id: 'build-a',
          rows: [row],
        }] })
      }
      if (sql.includes('FROM asset_provenance_receipts receipt') && sql.includes('AS rows_build_id')) {
        return Promise.resolve({ rows: [
          {
            asset_id: 'ga_tajaka', chart_id: CHART_ID, partition_key: '__whole_asset__', receipt_version: 'v1',
            receipt_build_id: 'build-a', writer_run_id: 'build-a', rows_build_id: 'build-a',
            receipt_state: 'proven', freshness_state: 'stale', output_digest_spec_sha256: 'a'.repeat(64),
            spec_active: true, receipt_run_state: 'completed', receipt_asset_present: true,
            receipt_asset_state: 'complete', receipt_asset_outcome: 'lit', writer_held_back: false,
            failed_cowriter_attempts: [], receipt_disposition: 'build', observed_at: '2026-11-21T00:00:00Z',
          },
          {
            asset_id: 'ga_positions', chart_id: CHART_ID, partition_key: '__whole_asset__', receipt_version: 'v1',
            receipt_build_id: 'build-a', writer_run_id: 'build-a', rows_build_id: 'build-a',
            receipt_state: 'proven', freshness_state: 'fresh', output_digest_spec_sha256: 'b'.repeat(64),
            spec_active: true, receipt_run_state: 'completed', receipt_asset_present: true,
            receipt_asset_state: 'complete', receipt_asset_outcome: 'lit', writer_held_back: false,
            failed_cowriter_attempts: [], receipt_disposition: 'build', observed_at: '2026-11-21T00:00:00Z',
          },
        ] })
      }
      if (sql.startsWith('SELECT MAX(level_n)')) return Promise.resolve({ rows: [{ max_level: 3 }] })
      throw new Error(`unexpected query: ${sql}`)
    })

    const result = await getDashasCapability.handler(args({ build_id: 'build-a' }), undefined)
    const content = result.content as Record<string, unknown>
    expect(content['natal_condition_provenance']).toBe('unavailable:no_served_generation')
    expect(content['natal_condition_cause']).toEqual({
      unresolved_assets: [{ asset_id: 'ga_tajaka', reason: 'receipt_not_fresh' }],
      withheld_builds: [{
        build_id: 'build-a',
        unresolved_asset_ids: ['ga_tajaka'],
        resolved_asset_ids: ['ga_positions'],
      }],
    })
    expect((result as { judgment_flags?: Array<{ code: string }> }).judgment_flags?.some(
      (f) => f.code === 'served_generation_unresolved_assets',
    )).toBe(true)

    const point = { chart_id: CHART_ID, system: 'vimshottari', level: 1, as_of_date: '2001-01-01' }
    const card = await getDashasCapability.handler(point, undefined)
    expect(card.content).toMatchObject({
      build_id: 'build-a', natal_condition_provenance: 'unavailable:no_served_generation',
      more_available: false, next_page_cursor: null,
      rows: [{ dasha_row_id: 'a', lord_graha: 'Venus', citation_ref: 'citation', verification_pass_status: 'single',
        lord_natal_dignity_d1: null, lord_natal_shadbala_total: null }],
    })
    expect(card).toMatchObject({ judgment_flags: expect.arrayContaining([expect.objectContaining({
      code: 'served_generation_unresolved_assets', detail: expect.stringContaining('ga_tajaka (receipt_not_fresh)'),
    })]) })
    const full = await getDashasCapability.handler({ ...point, fields: 'all' }, undefined)
    expect(full.content).toMatchObject({
      natal_condition_cause: content['natal_condition_cause'], rows: [{ lord_natal_sign: 'Libra' }],
    })
  })

  it('discloses (never silently claims re-derived) when served-generation resolution itself throws', async () => {
    const row = { ...dasha('a'), lord_graha: 'Venus' }
    queryMock.mockImplementation((sql: string) => {
      if (typeof sql !== 'string') return Promise.resolve({ rows: [] })
      if (sql.includes('replacement_fence AS')) {
        return Promise.resolve({ rows: [{
          replacement_in_progress: false,
          eligible_build_id: 'build-a',
          rows: [row],
        }] })
      }
      if (sql.includes('FROM asset_provenance_receipts receipt') && sql.includes('AS rows_build_id')) {
        return Promise.reject(new Error('receipts unavailable'))
      }
      if (sql.startsWith('SELECT MAX(level_n)')) return Promise.resolve({ rows: [{ max_level: 3 }] })
      throw new Error(`unexpected query: ${sql}`)
    })

    const result = await getDashasCapability.handler(args({ build_id: 'build-a' }), undefined)
    const content = result.content as Record<string, unknown>

    expect(result.is_error).toBe(false)
    const servedRow = (content.rows as Array<Record<string, unknown>>)[0]!
    expect(servedRow['lord_natal_dignity_d1']).toBeNull()
    expect(servedRow['natal_condition_source']).toBe('unavailable:resolution_failed')
    expect(servedRow['natal_condition_source']).not.toBe('chart_facts:re-derived@serve (WP-1.8/R-43)')
    expect(content['natal_condition_provenance']).toBe('unavailable:resolution_failed')
    expect(content['natal_condition_provenance']).not.toBe('chart_facts:re-derived@serve (WP-1.8/R-43)')
  })

  it('rejects fractional and huge finite pagination before issuing SQL, while safely flooring usable values', async () => {
    mockBuildPages({ eligibleBuild: 'build-a', rowsByBuild: { 'build-a': [dasha('a')] } })

    for (const invalid of [{ limit: 0.5 }, { limit: Number.POSITIVE_INFINITY }, { offset: 1_000_001 }]) {
      queryMock.mockClear()
      const result = await getDashasCapability.handler(args(invalid), undefined)
      expect(result).toMatchObject({ is_error: true, content: { code: 'invalid_pagination', restart_required: true } })
      expect(queryMock).not.toHaveBeenCalled()
    }

    const result = await getDashasCapability.handler(args({ limit: 3.9, offset: 1.9 }), undefined)
    expect(result).toMatchObject({ is_error: true, content: { code: 'page_cursor_required', restart_required: true } })
    expect(queryMock).not.toHaveBeenCalled()

    const firstPageResult = await getDashasCapability.handler(args({ limit: 3.9 }), undefined)
    expect(firstPageResult.is_error).toBe(false)
    const pageCall = queryMock.mock.calls.find(([sql]) => String(sql).includes('replacement_fence AS'))!
    expect(pageCall[1]).toEqual(expect.arrayContaining([CHART_ID, 4, 0]))
  })

  it('denies a cursor replay when a query filter changes instead of serving another family', async () => {
    const state = {
      eligibleBuild: 'build-a',
      rowsByBuild: { 'build-a': [dasha('a'), dasha('b'), dasha('c')] },
    }
    const database = mockBuildPages(state)
    const first = (await getDashasCapability.handler(args(), undefined)).content as Record<string, unknown>
    const result = await getDashasCapability.handler(args({ system: 'yogini', page_cursor: first.next_page_cursor }), undefined)

    expect(result).toMatchObject({ is_error: true, content: { code: 'page_cursor_filter_mismatch', restart_required: true } })
    expect(database.pageCalls).toHaveLength(1)
  })

  it('requires restart rather than falsely exhausting after a fresh receipt build switch', async () => {
    const state = {
      eligibleBuild: 'build-a',
      rowsByBuild: { 'build-a': [dasha('a'), dasha('b'), dasha('c')], 'build-b': [dasha('x')] },
    }
    const database = mockBuildPages(state)
    const first = (await getDashasCapability.handler(args(), undefined)).content as Record<string, unknown>

    state.eligibleBuild = 'build-b'
    const rebuilt = await getDashasCapability.handler(args({ page_cursor: first.next_page_cursor }), undefined)
    expect(rebuilt).toMatchObject({ is_error: true, content: { code: 'page_cursor_build_changed', restart_required: true } })
    expect(database.pageCalls).toHaveLength(2)
  })

  it('rejects payload tampering of the signed cursor build, offset, and filter fingerprint before querying', async () => {
    const database = mockBuildPages({ eligibleBuild: 'build-a', rowsByBuild: { 'build-a': [dasha('a'), dasha('b'), dasha('c')] } })
    const first = (await getDashasCapability.handler(args(), undefined)).content as Record<string, unknown>
    const original = first.next_page_cursor as string

    for (const mutate of [
      (payload: Record<string, unknown>) => { payload.offset = 0 },
      (payload: Record<string, unknown>) => { payload.build_id = 'build-b' },
      (payload: Record<string, unknown>) => { payload.filter_fingerprint = 'f'.repeat(64) },
    ]) {
      const result = await getDashasCapability.handler(args({ page_cursor: tamperCursor(original, mutate) }), undefined)
      expect(result).toMatchObject({ is_error: true, content: { code: 'invalid_page_cursor', restart_required: true } })
    }
    const [kid, payload, signature] = original.split('.')
    const alteredSignature = `${kid}.${payload}.${signature![0] === 'A' ? 'B' : 'A'}${signature!.slice(1)}`
    const signatureResult = await getDashasCapability.handler(args({ page_cursor: alteredSignature }), undefined)
    expect(signatureResult).toMatchObject({ is_error: true, content: { code: 'invalid_page_cursor', restart_required: true } })
    expect(database.pageCalls).toHaveLength(1)
  })

  it('accepts a cursor signed with the configured previous lifecycle key during key rotation', async () => {
    const state = { eligibleBuild: 'build-a', rowsByBuild: { 'build-a': [dasha('a'), dasha('b'), dasha('c')] } }
    mockBuildPages(state)
    const first = (await getDashasCapability.handler(args(), undefined)).content as Record<string, unknown>
    setSigningEnvironment({
      INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT_KID: 'inquiry-v2',
      INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT: Buffer.alloc(32, 9).toString('base64url'),
      INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS_KID: 'inquiry-v1',
      INQUIRY_LIFECYCLE_SIGNING_KEY_PREVIOUS: signingEnvironment.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT,
    })

    const continued = await getDashasCapability.handler(args({ page_cursor: first.next_page_cursor }), undefined)

    expect(continued).toMatchObject({ is_error: false, content: { rows: [expect.objectContaining({ dasha_row_id: 'c' })] } })
  })

  it('fails visibly without a valid lifecycle signing key rather than emitting a forgeable cursor', async () => {
    mockBuildPages({ eligibleBuild: 'build-a', rowsByBuild: { 'build-a': [dasha('a'), dasha('b'), dasha('c')] } })
    delete process.env.INQUIRY_LIFECYCLE_SIGNING_KEY_CURRENT

    const result = await getDashasCapability.handler(args(), undefined)

    expect(result).toMatchObject({ is_error: true, content: { code: 'page_cursor_signing_unavailable', restart_required: true } })
    expect(queryMock).not.toHaveBeenCalled()
  })

  it('does not select an unrelated completed build without a fresh proven ga_dashas receipt', async () => {
    const database = mockBuildPages({
      eligibleBuild: 'build-a', unrelatedCompletedBuild: 'unrelated-build-z',
      rowsByBuild: { 'build-a': [dasha('a')], 'unrelated-build-z': [dasha('z')] },
    })

    const result = await getDashasCapability.handler(args(), undefined)

    expect(result).toMatchObject({ is_error: false, content: { build_id: 'build-a', rows: [expect.objectContaining({ dasha_row_id: 'a' })] } })
    expect(database.pageCalls[0]?.sql).toContain("receipt.asset_id")
    expect(database.pageCalls[0]?.sql).toContain("receipt.output_digest_spec_sha256")
  })

  it('fences a standalone ga_dashas current run even when an old eligible receipt has an absent or partial page', async () => {
    const database = mockBuildPages({
      eligibleBuild: 'build-a', replacementInProgress: true,
      // A standalone writer has committed its build_run_assets=building lifecycle
      // before deleting/replacing this old receipt's snapshot. The adapter's
      // page slice may therefore be absent or partial, but must never read empty
      // as terminal while the same-statement fence is true.
      rowsByBuild: { 'build-a': [] },
    })

    const result = await getDashasCapability.handler(args(), undefined)

    expect(result).toMatchObject({ is_error: true, content: { code: 'ga_dashas_replacement_in_progress', restart_required: true } })
    expect(database.pageCalls).toHaveLength(1)
    expect(database.pageCalls[0]?.sql).toContain('build_run_assets')
    expect(database.pageCalls[0]?.sql).toContain("fenced_run.state IN ('planned', 'running', 'paused')")
  })

  it.each(['completed', 'error'] as const)(
    'requires restart when run A starts before B but ends %s after B minted the selected receipt',
    async (unreceiptedTerminalRun) => {
      const database = mockBuildPages({
        eligibleBuild: 'build-old',
        unreceiptedTerminalRun,
        terminalRunEndedAfterReceipt: true,
        rowsByBuild: { 'build-old': [] },
      })

      const result = await getDashasCapability.handler(args(), undefined)

      expect(result).toMatchObject({
        is_error: true,
        content: { code: 'ga_dashas_replacement_in_progress', restart_required: true },
      })
      expect(database.pageCalls[0]?.sql.replace(/\s+/g, ' ')).toContain('COALESCE(fenced_asset.ended_at, fenced_run.ended_at) IS NULL OR COALESCE(fenced_asset.ended_at, fenced_run.ended_at) >= eligible.observed_at')
      expect(database.pageCalls[0]?.sql).toContain('proven_receipt.build_id = fenced_run.id')
    },
  )

  it('does not permanently fence an old terminal failure that ended before the selected receipt', async () => {
    const database = mockBuildPages({
      eligibleBuild: 'build-new',
      unreceiptedTerminalRun: 'error',
      terminalRunEndedAfterReceipt: false,
      rowsByBuild: { 'build-new': [dasha('n')] },
    })

    const result = await getDashasCapability.handler(args(), undefined)

    expect(result).toMatchObject({
      is_error: false,
      content: { build_id: 'build-new', rows: [expect.objectContaining({ dasha_row_id: 'n' })] },
    })
    expect(database.pageCalls[0]?.sql.replace(/\s+/g, ' ')).toContain('COALESCE(fenced_asset.ended_at, fenced_run.ended_at) IS NULL OR COALESCE(fenced_asset.ended_at, fenced_run.ended_at) >= eligible.observed_at')
  })

  it('clears the post-clean fence when the latest fresh/proven receipt belongs to the new run', async () => {
    const database = mockBuildPages({
      eligibleBuild: 'build-new',
      rowsByBuild: { 'build-new': [dasha('n')] },
    })

    const result = await getDashasCapability.handler(args(), undefined)

    expect(result).toMatchObject({
      is_error: false,
      content: { build_id: 'build-new', rows: [expect.objectContaining({ dasha_row_id: 'n' })] },
    })
    expect(database.pageCalls[0]?.sql).toContain('proven_receipt.build_id = fenced_run.id')
  })
})
