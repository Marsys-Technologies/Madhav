import 'server-only'
import type { PoolClient } from 'pg'
import { withTransaction } from '@/lib/db/client'
import {
  canonicalManifestDigest, NirmanaFreezeEvidenceSchema, NirmanaFoundationLaneEvidenceSchema,
  NirmanaStageTransitionEvidenceSchema, nirmanaExecutionContractForRegistryRow,
  parseFreezableNirmanaElevationManifest, registryContractFingerprintInput,
} from './definitions'
import { buildNirmanaBaselineCandidate, programmeRegistryRows } from './monitor'
import { canonicalizeCampaignStageTransitions } from './projection'
import { hasTrustedCampaignWriter, PROGRAMME_READS, selectAcceptedLabels, type NirmanaElevationRawSources } from './snapshot'
import { NIRMANA_STAGE_IDS, NIRMANA_LAYER_NAMES } from './vocab'

// NIRMANA_SUPERSESSION_RECORD_v1_0 §§1–3: this specific revision deliberately
// remained frozen. Later registry edits do not alter historical membership.
export const ARCHIVED_REVISION = 't3-2026-09-11-8b884eac'
type Sources = Pick<NirmanaElevationRawSources, keyof typeof PROGRAMME_READS>
type Event = Sources['campaign_events'][number]
type Layer = keyof typeof NIRMANA_LAYER_NAMES
const terminals = new Set(['accepted_rebuild_observed', 'probe_accepted', 'static_accepted',
  'empty_accepted', 'producer_covered', 'source_accepted', 'retired_with_disposition'])

function verifiedManifest(row: Sources['campaign_definitions'][number]) {
  const manifest = parseFreezableNirmanaElevationManifest(row.manifest)
  return manifest && canonicalManifestDigest(manifest) === row.manifest_sha256 ? manifest : null
}

function freezeReceipt(event: Event) {
  return event.event_type === 'asset_frozen' && event.source_kind === 'server_reconstructed'
    && event.source_ref === `nirmana-elevation:freeze:${event.entity_id}`
    && NirmanaFreezeEvidenceSchema.safeParse(event.evidence_payload).success
}

// definitions.ts assertLayerFreezeLifecycleComplete looks across revisions for
// these five markers. Never transfer their credits to the successor.
function hasLifecycle(events: Event[], before: number) {
  const eligible = events.filter((event) => Date.parse(event.recorded_at) < before)
  const kinds = new Set(eligible.map((event) => event.event_type))
  return eligible.some(freezeReceipt) && kinds.has('asset_analysis_accepted')
    && kinds.has('optimization_verdict_accepted') && kinds.has('integrity_verified')
    && eligible.some((event) => terminals.has(event.event_type))
}

export function reconcileArchive(raw: Sources) {
  const definitions = raw.campaign_definitions.filter((row) => row.campaign_id === 'nirmana-elevation')
  const archived = definitions.filter((row) => row.definition_revision === ARCHIVED_REVISION)
  if (archived.length !== 1) return null
  const definition = archived[0]
  const manifest = verifiedManifest(definition)
  if (!manifest) return null
  const catalogue = selectAcceptedLabels(raw, definition)
  const historical = new Map(manifest.assets.map((asset) => [asset.asset_id, asset]))
  const sourceLayers = new Map(definitions.map((row) => [
    row.definition_revision, new Map(verifiedManifest(row)?.assets.map((asset) => [asset.asset_id, asset.layer])),
  ]))
  const events = raw.campaign_events.filter((event) => event.campaign_id === definition.campaign_id
    && hasTrustedCampaignWriter(event) && Date.parse(event.observed_at) > 0
    && Date.parse(event.recorded_at) > 0 && Date.parse(event.recorded_at) < Date.parse('2026-09-28T00:00:00+05:30'))
    .sort((a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at) || (a.event_id ?? '').localeCompare(b.event_id ?? ''))
  const lifecycle = new Map<string, Event[]>()
  for (const event of events) {
    if (event.entity_type !== 'asset' || !event.layer || historical.get(event.entity_id)?.layer !== event.layer
      || sourceLayers.get(event.definition_revision)?.get(event.entity_id) !== event.layer) continue
    const rows = lifecycle.get(event.entity_id) ?? []
    rows.push(event)
    lifecycle.set(event.entity_id, rows)
  }
  const receipts = manifest.assets.map((asset) => {
    const rows = lifecycle.get(asset.asset_id) ?? []
    const last = rows.filter(freezeReceipt).at(-1)
    return {
      id: asset.asset_id, layer: asset.layer, name: catalogue.labelsById.get(asset.asset_id)?.english_name ?? null,
      revision: last?.definition_revision ?? null, recorded: last?.recorded_at ?? null,
      lifecycleMarkers: hasLifecycle(rows, Infinity),
    }
  })
  const cohort = events.filter((event) => event.definition_revision === ARCHIVED_REVISION)
  const transitions = canonicalizeCampaignStageTransitions(cohort.filter((event) => event.event_type === 'stage_transition_accepted'))
  const stages = transitions.transitions.map(({ event, from, to, prerequisitesSha256 }, index) => {
    const before = Date.parse(event.recorded_at)
    const bound = prerequisitesSha256 === definition.manifest_sha256 && to === NIRMANA_STAGE_IDS[index]
      && from === (NIRMANA_STAGE_IDS[index - 1] ?? null)
      && NirmanaStageTransitionEvidenceSchema.safeParse(event.evidence_payload).success
    const lanes = new Set(cohort.flatMap((lane) => {
      if (lane.event_type !== 'foundation_lane_accepted' || lane.entity_type !== 'foundation_lane' || lane.layer !== null
        || lane.source_kind !== 'server_reconstructed' || lane.source_ref !== `nirmana-elevation:foundation-lane:${lane.entity_id}`
        || Date.parse(lane.recorded_at) >= before) return []
      const parsed = NirmanaFoundationLaneEvidenceSchema.safeParse(lane.evidence_payload)
      return parsed.success && parsed.data.manifest_sha256 === definition.manifest_sha256 && parsed.data.lane_id === lane.entity_id ? [lane.entity_id] : []
    }))
    const layer = manifest.assets.filter((asset) => asset.layer === from)
    const missing = layer.filter((asset) => !hasLifecycle(lifecycle.get(asset.asset_id) ?? [], before)).map((asset) => asset.asset_id)
    return { from, to, bound, recorded: event.recorded_at, lanes: from === 'F0_FOUNDATION' ? lanes.size : null,
      layerAssets: from && Object.hasOwn(NIRMANA_LAYER_NAMES, from) ? layer.length : null, missing }
  })
  const byRevision = definitions.map(({ definition_revision: revision }) => ({
    revision, latestFreezes: receipts.filter((asset) => asset.revision === revision).length,
  }))
  const byLayer = (Object.keys(NIRMANA_LAYER_NAMES) as Layer[]).map((id) => {
    const entries = receipts.filter((asset) => asset.layer === id)
    return { id, name: NIRMANA_LAYER_NAMES[id], assets: entries.length, freezes: entries.filter((asset) => asset.revision).length }
  })
  return {
    revision: ARCHIVED_REVISION, manifestSha256: definition.manifest_sha256, storedStatus: definition.definition_status,
    catalogue: catalogue.acceptedCatalogueRevision, catalogueConflicts: catalogue.contradictions,
    assets: receipts.length, freezes: receipts.filter((asset) => asset.revision).length,
    missingLabels: receipts.filter((asset) => !catalogue.labelsById.has(asset.id)).map((asset) => asset.id),
    byRevision, byLayer, receipts, stages, invalidTransitions: transitions.invalidEventCount, conflicts: transitions.contradictions,
  }
}

export function reviewRegistry(raw: Sources) {
  const definition = raw.campaign_definitions.find((row) => row.campaign_id === 'nirmana-elevation' && row.definition_revision === ARCHIVED_REVISION)
  const manifest = definition && verifiedManifest(definition)
  if (!manifest) return null
  const historical = new Map(manifest.assets.map((asset) => [asset.asset_id, asset]))
  const catalogue = selectAcceptedLabels(raw, definition)
  const population = programmeRegistryRows(raw.asset_registry)
  const currentIds = new Set(population.map((row) => row.asset_id))
  const rows = raw.asset_registry.map((row) => {
    const old = historical.get(row.asset_id)
    const live = registryContractFingerprintInput(row)
    const prior = old?.depends_on ?? []
    const deps = row.depends_on ?? []
    const label = catalogue.labelsById.get(row.asset_id)
    return {
      id: row.asset_id, included: currentIds.has(row.asset_id), historicalLayer: old?.layer ?? null,
      layer: live.layer, addedDependencies: deps.filter((id) => !prior.includes(id)).sort(),
      removedDependencies: prior.filter((id) => !deps.includes(id)).sort(),
      acceptedLabel: Boolean(label), proposedName: label ? null : row.english_name,
      proposedSanskrit: label ? null : row.sanskrit_name ?? null,
      active: row.is_active, status: row.catalog_status, writer: row.has_writer,
      nonTestRuntimeEvidence: row.has_non_test_runtime_evidence ?? null,
      obligation: currentIds.has(row.asset_id) ? nirmanaExecutionContractForRegistryRow(row).execution_obligation : null,
    }
  }).sort((a,b) => a.id.localeCompare(b.id))
  let candidateDigest: string | null = null
  try { candidateDigest = buildNirmanaBaselineCandidate(raw.asset_registry).manifest_sha256 } catch { /* Invalid candidates must remain unavailable. */ }
  return {
    candidateDigest, registry: rows.length, population: population.length,
    additions: rows.filter((row) => row.included && !row.historicalLayer).map((row) => row.id),
    removals: [...historical.keys()].filter((id) => !currentIds.has(id)).sort(),
    changed: rows.filter((row) => row.historicalLayer && (row.historicalLayer !== row.layer || row.addedDependencies.length || row.removedDependencies.length)).map((row) => row.id),
    unresolved: rows.filter((row) => row.obligation === 'unresolved').map((row) => row.id),
    missingLabels: rows.filter((row) => !row.acceptedLabel).map((row) => row.id),
    rows,
  }
}

export async function readProgrammeArchive(client: Pick<PoolClient, 'query'>) {
  const read = async <K extends keyof Sources>(key: K): Promise<Sources[K]> => (await client.query(PROGRAMME_READS[key])).rows as Sources[K]
  const raw = {
    campaign_definitions: await read('campaign_definitions'), campaign_events: await read('campaign_events'),
    asset_labels: await read('asset_labels'), asset_registry: await read('asset_registry'),
  }
  return { archive: reconcileArchive(raw), registry: reviewRegistry(raw) }
}

export function loadProgrammeArchive() {
  return withTransaction(async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return readProgrammeArchive(client)
  })
}
