import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ProgrammeArchive } from '@/components/nirmana-elevation/ProgrammeArchive'
import { ARCHIVED_REVISION, reconcileArchive, reviewRegistry, readProgrammeArchive } from '../archive'
import { buildNirmanaBaselineCandidate } from '../monitor'
import type { NirmanaElevationRawSources } from '../snapshot'

const at = '2026-09-10T00:00:00Z'
const prior = 'test-prior'
const asset = {
  asset_id: 'bg_fixture', layer: 'brahmagyan', scope: 'global', sort_order: 1, has_writer: true,
  asset_type: 'data', asset_kind: 'data', catalog_status: 'CURRENT', is_active: true, depends_on: [],
  target_table: 'fixture', count_sql: 'SELECT 1', integrity_check_sql: null, health_probe: null,
  natural_key_partition: null, superseded_by: null, data_disposition: null, dead_flag: null,
  english_name: 'Test registry name', sanskrit_name: null, english_description: null,
} satisfies NirmanaElevationRawSources['asset_registry'][number]

function fixture() {
  const { manifest, manifest_sha256 } = buildNirmanaBaselineCandidate([asset])
  const definition = {
    campaign_id: 'nirmana-elevation', definition_revision: ARCHIVED_REVISION,
    definition_status: 'frozen' as const, manifest, manifest_sha256, created_at: at,
  }
  const event = {
    campaign_id: definition.campaign_id, definition_revision: prior,
    event_type: 'asset_frozen', entity_type: 'asset', entity_id: asset.asset_id, layer: 'L0',
    observed_at: at, recorded_at: at, source_kind: 'server_reconstructed',
    source_ref: 'nirmana-elevation:freeze:bg_fixture', writer_identity: 'nirmana_evidence_ingress_writer',
    evidence_payload: { registry_fingerprint_sha256: 'c'.repeat(64), analysis_digest: 'a'.repeat(64), lifecycle_digest: 'b'.repeat(64) },
  }
  return {
    asset_registry: [asset, { ...asset, asset_id: 'bg_added', is_active: false }],
    campaign_definitions: [definition, { ...definition, definition_revision: prior, definition_status: 'superseded' as const }],
    campaign_events: [event], asset_labels: [],
  }
}

describe('historical Nirmāṇa evidence', () => {
  it('keeps the historical count separate from the registry, without assigning prior receipts to the last revision', () => {
    const raw = fixture()
    const archive = reconcileArchive(raw)!
    expect(archive).toMatchObject({ assets: 1, freezes: 1, missingLabels: [asset.asset_id] })
    expect(archive.receipts[0]).toMatchObject({ name: null, revision: prior, lifecycleMarkers: false })
    expect(archive.byRevision[0].latestFreezes).toBe(0)
    expect(reviewRegistry(raw)).toMatchObject({
      population: 2, additions: ['bg_added'], unresolved: ['bg_added'], candidateDigest: null,
    })
  })

  it('rejects a mismatched archive digest and never substitutes a newer revision', () => {
    const raw = fixture()
    raw.campaign_definitions[0].manifest_sha256 = '0'.repeat(64)
    expect(reconcileArchive(raw)).toBeNull()
    raw.campaign_definitions[0].definition_revision = 'unrelated'
    expect(reconcileArchive(raw)).toBeNull()
  })

  it('counts only the latest trusted receipt, rejecting invalid, unbound and post-supersession records', () => {
    const raw = fixture()
    const [freeze] = raw.campaign_events
    raw.campaign_events.push({ ...freeze, definition_revision: ARCHIVED_REVISION, recorded_at: '2026-09-11T01:02:00Z' })
    expect(reconcileArchive(raw)).toMatchObject({ freezes: 1, receipts: [{ revision: ARCHIVED_REVISION }] })
    raw.campaign_events = [
      { ...freeze, writer_identity: 'unknown' },
      { ...freeze, source_ref: 'other' },
      { ...freeze, layer: 'L1' },
      { ...freeze, definition_revision: 'missing' },
      { ...freeze, recorded_at: '2026-09-30T00:00:00Z' },
      { ...freeze, evidence_payload: { ...freeze.evidence_payload, lifecycle_digest: '' } },
    ]
    expect(reconcileArchive(raw)?.freezes).toBe(0)
  })

  it('refuses to credit a transition with a different manifest digest', () => {
    const raw = fixture()
    const transition = {
      ...raw.campaign_events[0], event_type: 'stage_transition_accepted', entity_type: 'campaign_stage',
      entity_id: 'BOOTSTRAP', layer: null, definition_revision: ARCHIVED_REVISION, source_ref: 'nirmana-elevation:stage-spine',
      evidence_payload: { schema_version: 'nirmana-stage-transition-receipt/v1', manifest_sha256: 'a'.repeat(64), from_stage: null, to_stage: 'BOOTSTRAP' },
    }
    expect(reconcileArchive({ ...raw, campaign_events: [transition] })?.stages[0].bound).toBe(false)
  })

  it('uses only four read queries and renders no live progress or approval controls', async () => {
    const raw = fixture()
    const query = vi.fn().mockResolvedValueOnce({ rows: raw.campaign_definitions })
      .mockResolvedValueOnce({ rows: raw.campaign_events }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: raw.asset_registry })
    const report = await readProgrammeArchive({ query })
    expect(query).toHaveBeenCalledTimes(4)
    for (const [sql] of query.mock.calls) expect(sql).toMatch(/^SELECT /)
    render(<ProgrammeArchive report={report} />)
    expect(screen.getByText(/Superseded 28 September/)).toBeVisible()
    expect(screen.getByText(/Unresolved execution obligations/)).toBeVisible()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByRole('button', { name: /accept|supersede|refresh/i })).toBeNull()
    expect(screen.getByRole('link', { name: 'Asset register' })).toHaveAttribute('href', '/admin/assets')
  })

  it('does not advertise synthetic fixture progress when the archive is missing', () => {
    render(<ProgrammeArchive report={{ archive: null, registry: null }} />)
    expect(screen.getByText(/Historical counts are unavailable/)).toBeVisible()
    expect(screen.queryByText(/distinct assets/)).toBeNull()
  })
})
