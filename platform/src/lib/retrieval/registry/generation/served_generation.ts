/**
 * Per-asset served-generation resolver (Pūrṇa Anveṣaṇa R1A / review RC-1).
 *
 * A chart has no chart-wide build identity: build runs are frequently scoped to a single
 * asset, so "the chart's latest completed run" usually wrote none of the rows a consumer
 * reads. Every consumer that must bind to current chart evidence resolves it here, per asset:
 *
 *   receipt  — the asset's proven, fresh, active-spec provenance receipt for the chart, issued
 *              by a completed run, or by a failed run in which THIS asset itself finished
 *              (per-asset admission, see {@link servedReceiptRunAdmitsSql});
 *   rows     — the run that actually wrote the served rows. Normally the receipting run; after a
 *              `skip_no_delta` run re-attributes an unchanged receipt, the rows keep the id of
 *              the most recent completed run that built the asset before it.
 *
 * An asset that cannot be proven this way is returned UNRESOLVED with a typed reason. The
 * resolver never guesses and never falls back to another asset's run.
 *
 * Multi-writer tables (chart_facts, bodha_msr_signals, …) are fenced by the SET of resolved
 * rows builds. That is sound because L1+ writers are per-chart delete-then-insert
 * (CLAUDE.md §N.3): once an asset is rebuilt its earlier rows no longer exist, so a row whose
 * build id belongs to the served set is a row of the asset that build currently serves.
 *
 * Durable generation heads (migrations 1035/1036) are owned and populated by the data plane.
 * Until they are populated and proven, receipts are the only source (`source` below); a
 * consumer never needs to change when heads become the source.
 */
import { query as defaultQuery } from '@/lib/db/client'
import { stableFingerprint } from '../knowledge/stable'

export type ServedGenerationQueryExecutor = (
  sql: string,
  params?: unknown[],
) => Promise<{ rows: Record<string, unknown>[] }>

export type UnresolvedGenerationReason =
  | 'no_chart_receipt'
  | 'receipt_not_proven'
  | 'receipt_not_fresh'
  | 'receipt_spec_retired'
  | 'receipt_run_not_completed'
  | 'receipt_run_asset_missing'
  | 'receipt_asset_not_complete'
  | 'receipt_disposition_unservable'
  | 'skip_chain_writer_missing'
  | 'intervening_attempt_unreceipted'
  | 'partition_generation_split'

export interface ServedPartitionReceipt {
  readonly partition_key: string
  readonly receipt_version: string
  readonly receipt_build_id: string | null
  /** The run that last wrote the asset's rows (before the intervening-attempt check). */
  readonly writer_run_id: string | null
  readonly rows_build_id: string | null
  readonly receipt_state: string
  readonly freshness_state: string | null
  readonly output_digest_spec_sha256: string | null
  readonly spec_active: boolean
  readonly receipt_run_state: string | null
  readonly receipt_disposition: string | null
  readonly observed_at: string
}

export interface ResolvedAssetGeneration {
  readonly asset_id: string
  readonly state: 'resolved'
  /** Run that issued the proven+fresh receipt (a skip_no_delta run after re-attribution). */
  readonly receipt_build_id: string
  /** Run whose rows are served — equal to receipt_build_id unless a no-delta run re-receipted. */
  readonly rows_build_id: string
  readonly rows_binding: 'receipt_run_wrote_rows' | 'skip_no_delta_writer'
  readonly output_digest_spec_sha256: string
  readonly observed_at: string
  readonly partitions: readonly ServedPartitionReceipt[]
}

export interface UnresolvedAssetGeneration {
  readonly asset_id: string
  readonly state: 'unresolved'
  readonly reason: UnresolvedGenerationReason
  readonly partitions: readonly ServedPartitionReceipt[]
}

export type AssetGeneration = ResolvedAssetGeneration | UnresolvedAssetGeneration

export interface ChartServedGeneration {
  readonly chart_id: string
  readonly source: 'per_asset_receipts'
  /** Stable identity of what is served: changes when any asset's served binding changes. */
  readonly generation_hash: string
  readonly assets: Readonly<Record<string, AssetGeneration>>
  /**
   * Sorted, de-duplicated rows builds that fence multi-writer tables: every resolved asset's
   * rows build, EXCEPT a build that is also the (last known) rows build of an unresolved asset.
   * Rows in a multi-writer table carry only a build id, so a run shared with an unresolved asset
   * cannot admit the resolved asset's rows without also admitting the unresolved asset's.
   */
  readonly served_build_ids: readonly string[]
  /** Table-scoped served builds: per target table, every resolved build not tainted on that table. */
  readonly served_build_ids_by_table?: Readonly<Record<string, readonly string[]>>
  /** Per-build tainted tables (when table metadata is present on receipts). */
  readonly withheld_tables_by_build?: Readonly<Record<string, readonly string[]>>
  /** Builds withheld from `served_build_ids`, with the unresolved and resolved assets sharing them. */
  readonly withheld_builds: readonly {
    readonly build_id: string
    readonly unresolved_asset_ids: readonly string[]
    readonly resolved_asset_ids: readonly string[]
  }[]
}

interface ServedReceiptAliases {
  readonly receipt: string
  readonly receiptRun: string
  readonly receiptAsset: string
}

/**
 * SQL expression for the run that last WROTE the asset's rows, as proven from a chart-scoped
 * receipt: the receipting run when it built the asset; after a `skip_no_delta` re-attribution,
 * the most recent attempt that completed a build of the asset before the skip.
 *
 * The writer's own RUN may have ended `failed` (another asset in the same run failed): the
 * asset's rows were still fully written and they, not an earlier run's deleted rows, are what
 * a no-delta receipt certifies. Evaluates to NULL when no writer can be proven.
 */
export function servedWriterRunIdSql(aliases: ServedReceiptAliases): string {
  const { receipt, receiptRun, receiptAsset } = aliases
  return `(CASE
      WHEN ${receiptAsset}.run_id IS NULL THEN NULL
      WHEN ${receiptAsset}.disposition = 'skip_no_delta' THEN (
        SELECT writer_asset.run_id
          FROM build_run_assets writer_asset
          JOIN build_runs writer_run ON writer_run.id = writer_asset.run_id
         WHERE writer_run.chart_id = ${receipt}.chart_id
           AND writer_asset.asset_id = ${receipt}.asset_id
           AND writer_asset.state = 'complete'
           AND (writer_asset.disposition IS NULL OR writer_asset.disposition = 'build')
           AND COALESCE(writer_asset.ended_at, writer_run.ended_at)
               <= COALESCE(${receiptAsset}.started_at, ${receiptRun}.started_at, ${receipt}.observed_at)
         ORDER BY COALESCE(writer_asset.ended_at, writer_run.ended_at) DESC, writer_asset.run_id DESC
         LIMIT 1)
      WHEN (${receiptAsset}.disposition IS NULL OR ${receiptAsset}.disposition = 'build')
       AND ${receiptAsset}.state = 'complete' THEN ${receipt}.build_id
      ELSE NULL
    END)`
}

/**
 * SQL predicate: some other dispatched attempt at this asset was still able to mutate its rows
 * after `writer` finished writing them (a failed/aborted/in-flight attempt, or a completed
 * build that never issued its own receipt). Heavy writers commit per sub-step, so such an
 * attempt may have deleted or replaced part of the writer's rows. A `skip_no_delta` attempt
 * writes nothing and never counts; a never-dispatched queued row never counts.
 */
function interveningAttemptSql(aliases: ServedReceiptAliases, writer: string): string {
  const { receipt } = aliases
  return `EXISTS (
        SELECT 1
          FROM build_run_assets attempt
          JOIN build_runs attempt_run ON attempt_run.id = attempt.run_id
         WHERE attempt_run.chart_id = ${receipt}.chart_id
           AND attempt.asset_id = ${receipt}.asset_id
           AND attempt.run_id <> ${writer}
           AND attempt.started_at IS NOT NULL
           AND attempt.state IN ('building', 'error', 'aborted', 'complete')
           AND attempt.disposition IS DISTINCT FROM 'skip_no_delta'
           AND COALESCE(attempt.ended_at, attempt_run.ended_at, 'infinity'::timestamptz) > (
             SELECT COALESCE(writer_done.ended_at, writer_done_run.ended_at)
               FROM build_run_assets writer_done
               JOIN build_runs writer_done_run ON writer_done_run.id = writer_done.run_id
              WHERE writer_done.run_id = ${writer} AND writer_done.asset_id = ${receipt}.asset_id))`
}

/**
 * SQL expression for the run whose rows a chart-scoped receipt currently serves: the proven
 * writer, unless a later attempt could have mutated those rows (then NULL — fail closed).
 *
 * `receipt`, `receiptRun`, and `receiptAsset` are the aliases of the joined
 * asset_provenance_receipts, build_runs (receipt.build_id), and build_run_assets
 * (receipt run × receipt asset) rows. This is the single reviewed rule; every consumer that
 * joins rows to a receipt uses it.
 */
export function servedRowsBuildIdSql(aliases: ServedReceiptAliases): string {
  const writer = servedWriterRunIdSql(aliases)
  return `(CASE WHEN ${interveningAttemptSql(aliases, writer)} THEN NULL ELSE ${writer} END)`
}

/**
 * LEFT JOINs that attach the receipting run and its asset row to a chart receipt alias.
 * Pair with {@link servedReceiptColumnsSql}; every consumer that classifies receipts uses both.
 */
export function servedReceiptJoinsSql(aliases: ServedReceiptAliases): string {
  const { receipt, receiptRun, receiptAsset } = aliases
  return `LEFT JOIN build_runs ${receiptRun}
      ON ${receiptRun}.id = ${receipt}.build_id AND ${receiptRun}.chart_id = ${receipt}.chart_id
    LEFT JOIN build_run_assets ${receiptAsset}
      ON ${receiptAsset}.run_id = ${receipt}.build_id AND ${receiptAsset}.asset_id = ${receipt}.asset_id`
}

/**
 * `asset_throughput.state` values that mean "this asset's build in its run finished": the
 * orchestrator's own success allowlist (`_SUCCESS_OUTCOMES` in pipeline/orchestrator/runner.py)
 * minus the `build_run_assets` literal. `build_run_assets.state = 'complete'` alone is NOT such
 * a witness: asset_runner writes it for every terminal outcome, including a build SATYA-DĪPA
 * held back as `incomplete` (rows present, substep plan unfinished) which still persists a
 * receipt. A held-back or errored asset therefore never admits a failed run's receipt.
 */
export const SERVED_ASSET_SUCCESS_STATES = ['lit', 'mature', 'dormant', 'service_ok'] as const

/**
 * The receipt's asset's outcome in its run, read from the chart-scoped asset_throughput row
 * (one row per chart x asset: partial unique indexes of migrations 171/184). NULL when no such
 * row exists, which fails closed in {@link servedReceiptRunAdmitsSql}.
 */
export function servedAssetOutcomeSql(aliases: ServedReceiptAliases): string {
  const { receipt } = aliases
  return `(SELECT served_outcome.state
             FROM asset_throughput served_outcome
            WHERE served_outcome.asset_id = ${receipt}.asset_id
              AND served_outcome.chart_id IS NOT DISTINCT FROM ${receipt}.chart_id
            LIMIT 1)`
}

/**
 * SQL predicate: the receipt's issuing run may serve, per ASSET (N-208).
 *
 *   - a `completed` run serves (unchanged);
 *   - a `failed` run serves ONLY the assets that themselves finished in it: the asset's own
 *     build_run_assets row is `complete` and its chart-scoped outcome is a success state. One
 *     unrelated asset failing a ~75-asset run must not unserve every asset that completed and
 *     verified; a failed, errored, held-back (`incomplete`) or never-run asset still never serves;
 *   - `planned`, `running`, `paused` and `stopped` (cancelled) runs never serve.
 *
 * The receipt's own gates (proven, fresh, active spec) and the intervening-attempt rule in
 * {@link servedRowsBuildIdSql} apply on top, exactly as for a completed run. Every reader that
 * joins a receipt to its run uses this predicate; {@link receiptRunAdmits} is its TS twin.
 */
export function servedReceiptRunAdmitsSql(aliases: ServedReceiptAliases): string {
  const { receiptRun, receiptAsset } = aliases
  const states = SERVED_ASSET_SUCCESS_STATES.map((state) => `'${state}'`).join(', ')
  return `(${receiptRun}.state = 'completed'
      OR (${receiptRun}.state = 'failed'
          AND ${receiptAsset}.state = 'complete'
          AND ${servedAssetOutcomeSql(aliases)} IN (${states})
          AND NOT ${servedWriterHeldBackSql(aliases)}))`
}

/**
 * SQL expression: the run that last WROTE the receipt asset's rows was held back by the orchestrator
 * (`asset.noop_completion_rejected`: rows present, substep plan unfinished). Such a build persists a
 * proven receipt and a `complete/build` asset row, and a later `skip_no_delta` re-attributes that
 * receipt and restores the throughput state to `lit`; neither laundered signal may admit a failed
 * run. The event is committed in the same transaction as the hold, so it is a per-run witness.
 */
export function servedWriterHeldBackSql(aliases: ServedReceiptAliases): string {
  const { receipt } = aliases
  return `EXISTS (
        SELECT 1
          FROM orchestrator_event_register held_back
         WHERE held_back.event_type = 'asset.noop_completion_rejected'
           AND held_back.asset_id = ${receipt}.asset_id
           AND lower(held_back.chart_id) = ${receipt}.chart_id::text
           AND held_back.run_id = (${servedWriterRunIdSql(aliases)})::text)`
}

/** Classification columns (beyond the receipt's own identity and state) for one receipt row. */
export function servedReceiptColumnsSql(aliases: ServedReceiptAliases, chartParam = '$1::uuid'): string {
  const { receipt, receiptRun, receiptAsset } = aliases
  return `${receipt}.partition_key,
         ${receipt}.build_id::text AS receipt_build_id,
         ${servedWriterRunIdSql(aliases)}::text AS writer_run_id,
         ${servedRowsBuildIdSql(aliases)}::text AS rows_build_id,
         EXISTS (
           SELECT 1 FROM asset_output_digest_specs served_spec
            WHERE served_spec.asset_id = ${receipt}.asset_id
              AND served_spec.spec_sha256 = ${receipt}.output_digest_spec_sha256
              AND served_spec.retired_at IS NULL
         ) AS spec_active,
         ${receiptRun}.state AS receipt_run_state,
         ${receiptAsset}.run_id IS NOT NULL AS receipt_asset_present,
         ${receiptAsset}.state AS receipt_asset_state,
         ${servedAssetOutcomeSql(aliases)} AS receipt_asset_outcome,
         ${servedWriterHeldBackSql(aliases)} AS writer_held_back,
         ${servedFailedCowriterAttemptsSql(chartParam)} AS failed_cowriter_attempts,
         ${receiptAsset}.disposition AS receipt_disposition`
}

const ALIASES: ServedReceiptAliases = { receipt: 'receipt', receiptRun: 'receipt_run', receiptAsset: 'receipt_asset' }

const RESOLVER_SQL = `
  SELECT receipt.asset_id,
         receipt.chart_id::text AS chart_id,
         receipt.receipt_version,
         receipt.receipt_state,
         freshness.freshness_state,
         receipt.output_digest_spec_sha256,
         receipt.observed_at::text AS observed_at,
         asset_reg.target_table AS registry_target_table,
         asset_reg.clear_tables AS registry_clear_tables,
         asset_reg.storage_type AS registry_storage_type,
         asset_reg.depends_on AS registry_depends_on,
         ${servedReceiptColumnsSql(ALIASES)}
    FROM asset_provenance_receipts receipt
    LEFT JOIN asset_freshness freshness
      ON freshness.asset_id = receipt.asset_id
     AND freshness.scope_key = receipt.scope_key
     AND freshness.partition_key = receipt.partition_key
     AND freshness.receipt_version = receipt.receipt_version
    LEFT JOIN asset_registry asset_reg
      ON asset_reg.asset_id = receipt.asset_id
    ${servedReceiptJoinsSql(ALIASES)}
   WHERE receipt.chart_id = $1::uuid
     AND ($2::text[] IS NULL OR receipt.asset_id = ANY($2::text[]))
   ORDER BY receipt.asset_id, receipt.partition_key`

/**
 * Failed-run attempts that may have left partial rows in a SHARED table, computed from
 * build_run_assets (never from receipts). Reported: every dispatched (non-no-delta) attempt of an
 * asset that shares its target table with another active writer, sitting in a `failed` run on this
 * chart, that did NOT finish (finished = state complete AND a success outcome), unless a LATER
 * attempt at the same asset FINISHED. Only a finished later attempt supersedes: a retry that has
 * merely started (building, in a running run) may not have deleted the earlier partial rows yet,
 * and heavy writers commit per sub-step, so the failed run stays withheld until the retry lands.
 *
 * An uncorrelated scalar subquery (`chartParam` is the statement's chart placeholder, e.g. `$1::uuid`),
 * so it is evaluated once per statement and rides on the receipt rows: the resolver stays ONE query.
 * Shape: jsonb array of {asset_id, run_id}. The taint is per run, not per target table (accepted).
 */
export function servedFailedCowriterAttemptsSql(chartParam: string): string {
  const states = SERVED_ASSET_SUCCESS_STATES.map((state) => `'${state}'`).join(', ')
  const finished = (attempt: string) => `(${attempt}.state = 'complete' AND EXISTS (
           SELECT 1 FROM asset_throughput served_outcome
            WHERE served_outcome.asset_id = ${attempt}.asset_id
              AND served_outcome.chart_id = ${chartParam}
              AND served_outcome.state IN (${states})))`
  return `(SELECT COALESCE(jsonb_agg(jsonb_build_object('asset_id', failed_attempt.asset_id, 'run_id', failed_attempt.run_id::text, 'target_table', (SELECT ar_fc.target_table FROM asset_registry ar_fc WHERE ar_fc.asset_id = failed_attempt.asset_id))
                                    ORDER BY failed_attempt.asset_id, failed_attempt.run_id), '[]'::jsonb)
    FROM build_run_assets failed_attempt
    JOIN build_runs failed_run ON failed_run.id = failed_attempt.run_id
   WHERE failed_run.chart_id = ${chartParam}
     AND failed_run.state = 'failed'
     AND failed_attempt.started_at IS NOT NULL
     AND failed_attempt.state IN ('building', 'error', 'aborted', 'complete')
     AND failed_attempt.disposition IS DISTINCT FROM 'skip_no_delta'
     AND NOT ${finished('failed_attempt')}
     AND EXISTS (
           SELECT 1
             FROM asset_registry cowriter_self
             JOIN asset_registry cowriter_peer
               ON cowriter_peer.target_table = cowriter_self.target_table
              AND cowriter_peer.asset_id <> cowriter_self.asset_id
              AND cowriter_peer.is_active IS TRUE
              AND cowriter_peer.has_writer IS TRUE
            WHERE cowriter_self.asset_id = failed_attempt.asset_id
              AND cowriter_self.target_table IS NOT NULL)
     AND NOT EXISTS (
           SELECT 1
             FROM build_run_assets later
             JOIN build_runs later_run ON later_run.id = later.run_id
            WHERE later_run.chart_id = ${chartParam}
              AND later.asset_id = failed_attempt.asset_id
              AND later.run_id <> failed_attempt.run_id
              AND later.started_at IS NOT NULL
              AND later.disposition IS DISTINCT FROM 'skip_no_delta'
              AND COALESCE(later.ended_at, later_run.ended_at, 'infinity'::timestamptz)
                  > COALESCE(failed_attempt.ended_at, failed_run.ended_at, 'infinity'::timestamptz)
              AND ${finished('later')}))`
}

export interface FailedCowriterAttempt {
  readonly asset_id: string
  readonly run_id: string
  readonly target_table: string | null
}

export interface ResolverRow extends ServedPartitionReceipt {
  readonly asset_id: string
  readonly registry_target_table: string | null
  readonly registry_clear_tables: readonly string[]
  readonly registry_storage_type: string | null
  readonly registry_depends_on: readonly string[]
  readonly receipt_asset_present: boolean
  /** The receipt asset's own build_run_assets.state (null when absent or not selected). */
  readonly receipt_asset_state: string | null
  /** The receipt asset's chart-scoped asset_throughput.state (null when no row exists). */
  readonly receipt_asset_outcome: string | null
  /** The run that wrote the asset's rows was held back (asset.noop_completion_rejected). */
  readonly writer_held_back: boolean
  /** Chart-wide failed shared-table attempts (same value on every row of one statement). */
  readonly failed_cowriter_attempts: readonly FailedCowriterAttempt[]
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

function failedAttempts(value: unknown): FailedCowriterAttempt[] {
  const parsed = typeof value === 'string' ? (() => { try { return JSON.parse(value) as unknown } catch { return [] } })() : value
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .filter((item) => typeof item['asset_id'] === 'string' && typeof item['run_id'] === 'string')
    .map((item) => ({
      asset_id: String(item['asset_id']),
      run_id: String(item['run_id']),
      target_table: text(item['target_table']),
    }))
}

/**
 * Multi-table writers beyond `asset_registry.target_table` (mirrored from `cockpit/assetClearSpec.ts`
 * so table-scoped taint never misses a secondary table written by an unresolved asset).
 */
const ASSET_EXTRA_TABLES: Readonly<Record<string, readonly string[]>> = {
  ga_condition: ['ga_condition_composite', 'chart_facts'],
  bo_karanajala: ['bodha_contradictions', 'bodha_cgm_edges'],
  bo_sangati: ['bodha_convergence', 'bodha_cdlm_cells', 'bodha_triangulation'],
  bo_upaya: [
    'bodha_rm_resonances',
    'bodha_rm_remedy_prescriptions',
    'bodha_rm_chart_summary',
    'bodha_rm_dosha_remedy_bundles',
    'bodha_rm_dasha_windowed_prescriptions',
    'bodha_rm_pattern_remedies',
  ],
  bo_cdlm_summary: ['bodha_cdlm_chart_summary', 'bodha_cdlm_domain_rollups', 'bodha_cdlm_pattern_clusters'],
  bo_cgm_motifs: ['bodha_cgm_motifs', 'bodha_cgm_sub_graphs', 'bodha_cgm_chart_topology_summary'],
  bo_anveshana: ['bodha_anomalies', 'bodha_discoveries'],
  mi_pramana: ['mimamsa_reliability', 'mimamsa_calibration'],
  mi_pariksha: ['mimamsa_attribution', 'mimamsa_discoveries', 'mimamsa_qa_eval'],
  mi_darshana: ['mimamsa_insight_embeddings', 'mimamsa_insight_units'],
  mi_adhilepa: [
    'mimamsa_load_bearing',
    'mimamsa_convergence_adjustment',
    'mimamsa_anchor_adjustment',
    'mimamsa_signal_adjustment',
    'mimamsa_fact_adjustment',
  ],
  ph_rectification: ['phala_rectification_best', 'phala_rectification'],
  bg_prashna_rules: [
    'bg_prashna_lagna_methods',
    'bg_prashna_tajik_yogas',
    'bg_prashna_significators',
    'bg_prashna_fructification_rules',
    'bg_prashna_special_techniques',
  ],
}

function assetTargetTables(assetId: string, primaryTable: string | null, clearTables: readonly string[]): string[] {
  const extra = ASSET_EXTRA_TABLES[assetId] ?? []
  const all = [...(primaryTable ? [primaryTable] : []), ...clearTables, ...extra]
  return [...new Set(all)].sort()
}

function toRow(raw: Record<string, unknown>): ResolverRow {
  return {
    asset_id: String(raw['asset_id']),
    registry_target_table: text(raw['registry_target_table']),
    registry_clear_tables: stringList(raw['registry_clear_tables']),
    registry_storage_type: text(raw['registry_storage_type']),
    registry_depends_on: stringList(raw['registry_depends_on']),
    partition_key: String(raw['partition_key']),
    receipt_version: String(raw['receipt_version']),
    receipt_build_id: text(raw['receipt_build_id']),
    writer_run_id: text(raw['writer_run_id']),
    rows_build_id: text(raw['rows_build_id']),
    receipt_state: String(raw['receipt_state']),
    freshness_state: text(raw['freshness_state']),
    output_digest_spec_sha256: text(raw['output_digest_spec_sha256']),
    spec_active: raw['spec_active'] === true,
    receipt_run_state: text(raw['receipt_run_state']),
    receipt_asset_present: raw['receipt_asset_present'] === true,
    receipt_asset_state: text(raw['receipt_asset_state']),
    receipt_asset_outcome: text(raw['receipt_asset_outcome']),
    writer_held_back: raw['writer_held_back'] === true,
    failed_cowriter_attempts: failedAttempts(raw['failed_cowriter_attempts']),
    receipt_disposition: text(raw['receipt_disposition']),
    observed_at: String(raw['observed_at']),
  }
}

/**
 * TS twin of {@link servedReceiptRunAdmitsSql} (per-asset run admission, N-208): a completed run
 * admits its receipts; a failed run admits only the receipt of an asset that itself finished in it.
 */
export function receiptRunAdmits(row: {
  readonly receipt_run_state: string | null
  readonly receipt_asset_state: string | null
  readonly receipt_asset_outcome: string | null
  readonly writer_held_back?: boolean
}): boolean {
  if (row.receipt_run_state === 'completed') return true
  return row.receipt_run_state === 'failed'
    && row.writer_held_back !== true
    && row.receipt_asset_state === 'complete'
    && (SERVED_ASSET_SUCCESS_STATES as readonly string[]).includes(row.receipt_asset_outcome ?? '')
}

function partitionDefect(row: ResolverRow): UnresolvedGenerationReason | null {
  if (row.receipt_state !== 'proven') return 'receipt_not_proven'
  if (row.freshness_state !== 'fresh') return 'receipt_not_fresh'
  if (!row.spec_active) return 'receipt_spec_retired'
  if (row.receipt_build_id === null || (row.receipt_run_state !== 'completed' && row.receipt_run_state !== 'failed')) {
    return 'receipt_run_not_completed'
  }
  if (!row.receipt_asset_present) return 'receipt_run_asset_missing'
  if (!receiptRunAdmits(row)) return 'receipt_asset_not_complete'
  if (row.rows_build_id === null) {
    if (row.writer_run_id !== null) return 'intervening_attempt_unreceipted'
    return row.receipt_disposition === 'skip_no_delta' ? 'skip_chain_writer_missing' : 'receipt_disposition_unservable'
  }
  return null
}

function publicPartition(row: ResolverRow): ServedPartitionReceipt {
  return {
    partition_key: row.partition_key,
    receipt_version: row.receipt_version,
    receipt_build_id: row.receipt_build_id,
    writer_run_id: row.writer_run_id,
    rows_build_id: row.rows_build_id,
    receipt_state: row.receipt_state,
    freshness_state: row.freshness_state,
    output_digest_spec_sha256: row.output_digest_spec_sha256,
    spec_active: row.spec_active,
    receipt_run_state: row.receipt_run_state,
    receipt_disposition: row.receipt_disposition,
    observed_at: row.observed_at,
  }
}

/** Classify one asset's chart-scoped receipts into a served binding or a typed refusal. */
export function classifyAssetGeneration(assetId: string, rows: readonly ResolverRow[]): AssetGeneration {
  const partitions = rows.map(publicPartition)
  if (!rows.length) return { asset_id: assetId, state: 'unresolved', reason: 'no_chart_receipt', partitions }
  for (const row of rows) {
    const defect = partitionDefect(row)
    if (defect) return { asset_id: assetId, state: 'unresolved', reason: defect, partitions }
  }
  const rowsBuilds = new Set(rows.map((row) => row.rows_build_id))
  const receiptBuilds = new Set(rows.map((row) => row.receipt_build_id))
  const specs = new Set(rows.map((row) => row.output_digest_spec_sha256))
  if (rowsBuilds.size !== 1 || receiptBuilds.size !== 1 || specs.size !== 1) {
    return { asset_id: assetId, state: 'unresolved', reason: 'partition_generation_split', partitions }
  }
  const [first] = rows
  const rowsBuildId = first!.rows_build_id!
  const receiptBuildId = first!.receipt_build_id!
  return {
    asset_id: assetId,
    state: 'resolved',
    receipt_build_id: receiptBuildId,
    rows_build_id: rowsBuildId,
    rows_binding: rowsBuildId === receiptBuildId ? 'receipt_run_wrote_rows' : 'skip_no_delta_writer',
    output_digest_spec_sha256: first!.output_digest_spec_sha256!,
    observed_at: rows.map((row) => row.observed_at).sort().at(-1)!,
    partitions,
  }
}

export function chartServedGenerationFromRows(
  chartId: string,
  requestedAssetIds: readonly string[] | null,
  rawRows: readonly Record<string, unknown>[],
): ChartServedGeneration {
  // Only this chart's receipts can bind a chart generation (defensive against callers that
  // share one row set between chart-scoped and global receipts).
  const chartKey = chartId.toLowerCase()
  const rows = rawRows
    .filter((raw) => raw['chart_id'] === undefined
      || (typeof raw['chart_id'] === 'string' && raw['chart_id'].toLowerCase() === chartKey))
    .filter((raw) => typeof raw['asset_id'] === 'string' && raw['asset_id'].length > 0)
    .map(toRow)
  const byAsset = new Map<string, ResolverRow[]>()
  for (const assetId of requestedAssetIds ?? []) byAsset.set(assetId, [])
  for (const row of rows) byAsset.set(row.asset_id, [...(byAsset.get(row.asset_id) ?? []), row])
  const assets: Record<string, AssetGeneration> = {}
  for (const assetId of [...byAsset.keys()].sort()) assets[assetId] = classifyAssetGeneration(assetId, byAsset.get(assetId)!)
  const resolved = Object.values(assets).filter((asset): asset is ResolvedAssetGeneration => asset.state === 'resolved')
  // A run whose rows an unresolved asset may still hold taints ONLY the target tables that
  // asset writes (plus any dependent view/derived assets), or the whole run when its target
  // table is unknown (fail closed).
  const assetMeta = new Map<string, { tables: string[]; storageType: string | null; dependsOn: string[] }>()
  for (const row of rows) {
    const prev = assetMeta.get(row.asset_id)
    const tables = assetTargetTables(row.asset_id, row.registry_target_table, row.registry_clear_tables)
    const mergedTables = prev ? [...new Set([...prev.tables, ...tables])].sort() : tables
    const mergedDeps = prev ? [...new Set([...prev.dependsOn, ...row.registry_depends_on])].sort() : [...row.registry_depends_on]
    assetMeta.set(row.asset_id, {
      tables: mergedTables,
      storageType: row.registry_storage_type ?? prev?.storageType ?? null,
      dependsOn: mergedDeps,
    })
  }

  const globalTaint = new Map<string, Set<string>>()
  const taintByTable = new Map<string, Map<string, Set<string>>>()
  const allTaint = new Map<string, Set<string>>()
  const taintedTablesByBuild = new Map<string, Set<string>>()

  const addGlobalTaint = (build: string, assetId: string) => {
    globalTaint.set(build, new Set([...(globalTaint.get(build) ?? []), assetId]))
    allTaint.set(build, new Set([...(allTaint.get(build) ?? []), assetId]))
    taintedTablesByBuild.set(build, new Set([...(taintedTablesByBuild.get(build) ?? []), '*']))
  }
  const addTableTaint = (table: string, build: string, assetId: string) => {
    let byBuild = taintByTable.get(table)
    if (!byBuild) {
      byBuild = new Map()
      taintByTable.set(table, byBuild)
    }
    byBuild.set(build, new Set([...(byBuild.get(build) ?? []), assetId]))
    allTaint.set(build, new Set([...(allTaint.get(build) ?? []), assetId]))
    taintedTablesByBuild.set(build, new Set([...(taintedTablesByBuild.get(build) ?? []), table]))
  }

  const unresolvedIds = new Set<string>()
  for (const asset of Object.values(assets)) {
    if (asset.state !== 'unresolved') continue
    unresolvedIds.add(asset.asset_id)
    const meta = assetMeta.get(asset.asset_id)
    const tables = meta?.tables ?? []
    for (const partition of asset.partitions) {
      const build = partition.rows_build_id ?? partition.writer_run_id
      if (!build) continue
      if (tables.length === 0) addGlobalTaint(build, asset.asset_id)
      else for (const table of tables) addTableTaint(table, build, asset.asset_id)
    }
  }
  // Propagate dependency taint into views and derived assets whose declared dependencies are unresolved.
  for (const asset of Object.values(assets)) {
    const meta = assetMeta.get(asset.asset_id)
    if (!meta || meta.tables.length === 0) continue
    const badDeps = meta.dependsOn.filter((dep) => unresolvedIds.has(dep))
    if (badDeps.length === 0) continue
    for (const partition of asset.partitions) {
      const build = partition.rows_build_id ?? partition.writer_run_id
      if (!build) continue
      for (const table of meta.tables) {
        for (const dep of badDeps) addTableTaint(table, build, dep)
      }
    }
  }
  // Failed co-writer attempts: scope to the co-writer's target tables when known; whole run otherwise.
  for (const attempt of rows.flatMap((row) => row.failed_cowriter_attempts)) {
    const meta = assetMeta.get(attempt.asset_id)
    const tables = assetTargetTables(attempt.asset_id, attempt.target_table ?? meta?.tables[0] ?? null, [])
    if (tables.length === 0) addGlobalTaint(attempt.run_id, attempt.asset_id)
    else for (const table of tables) addTableTaint(table, attempt.run_id, attempt.asset_id)
  }

  const servedByTable = new Map<string, Set<string>>()
  for (const asset of resolved) {
    const tables = assetMeta.get(asset.asset_id)?.tables ?? []
    if (globalTaint.has(asset.rows_build_id)) continue
    for (const table of tables) {
      if (taintByTable.get(table)?.has(asset.rows_build_id)) continue
      if (!servedByTable.has(table)) servedByTable.set(table, new Set())
      servedByTable.get(table)!.add(asset.rows_build_id)
    }
  }
  const served_build_ids_by_table: Record<string, readonly string[]> = Object.fromEntries(
    [...servedByTable.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([table, builds]) => [table, [...builds].sort()]),
  )
  const hasTableMetadata = [...assetMeta.values()].some((meta) => meta.tables.length > 0)
  const withheld_tables_by_build: Record<string, readonly string[]> = Object.fromEntries(
    [...taintedTablesByBuild.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([build, tables]) => [build, [...tables].sort()]),
  )

  const served_build_ids = [...new Set(resolved.map((asset) => asset.rows_build_id))]
    .filter((build) => !allTaint.has(build))
    .sort()
  const withheld_builds = [...allTaint.keys()].sort()
    .map((build_id) => ({
      build_id,
      unresolved_asset_ids: [...allTaint.get(build_id)!].sort(),
      resolved_asset_ids: resolved.filter((asset) => asset.rows_build_id === build_id).map((asset) => asset.asset_id).sort(),
    }))
    .filter((entry) => entry.resolved_asset_ids.length > 0)
  const generation_hash = stableFingerprint({
    chart_id: chartId,
    source: 'per_asset_receipts',
    assets: Object.values(assets).map((asset) => asset.state === 'resolved'
      ? {
          asset_id: asset.asset_id,
          rows_build_id: asset.rows_build_id,
          receipt_build_id: asset.receipt_build_id,
          output_digest_spec_sha256: asset.output_digest_spec_sha256,
          receipt_versions: asset.partitions.map((partition) => `${partition.partition_key}:${partition.receipt_version}`),
        }
      : { asset_id: asset.asset_id, unresolved: asset.reason }),
  })
  return {
    chart_id: chartId,
    source: 'per_asset_receipts',
    generation_hash,
    assets,
    served_build_ids,
    ...(hasTableMetadata ? { served_build_ids_by_table, withheld_tables_by_build } : {}),
    withheld_builds,
  }
}

/**
 * Return the served build set safe for reading ALL of `tables`. A build is admitted only if
 * at least one resolved asset writes one of `tables` and NONE of `tables` is tainted for that
 * build. Falls back to `generation.served_build_ids` when table metadata is absent (test mocks).
 */
export function servedBuildIdsForTables(
  generation: Pick<ChartServedGeneration, 'served_build_ids' | 'served_build_ids_by_table' | 'withheld_tables_by_build'>,
  tables: readonly string[],
): readonly string[] {
  if (!generation.served_build_ids_by_table) return generation.served_build_ids
  const requested = [...new Set(tables)]
  if (requested.length === 0) return generation.served_build_ids
  const taintedForRequested = new Set<string>()
  for (const [buildId, tainted] of Object.entries(generation.withheld_tables_by_build ?? {})) {
    if (tainted.includes('*') || tainted.some((t) => requested.includes(t))) {
      taintedForRequested.add(buildId)
    }
  }
  const builds = new Set<string>()
  for (const table of requested) {
    for (const build of generation.served_build_ids_by_table[table] ?? []) {
      if (!taintedForRequested.has(build)) builds.add(build)
    }
  }
  return [...builds].sort()
}

/**
 * Resolve the served generation of `assetIds` (or of every asset holding a chart receipt when
 * `assetIds` is null) for one chart. Query failures propagate: callers must fail closed.
 */
export async function resolveChartServedGeneration(
  chartId: string,
  assetIds: readonly string[] | null,
  query: ServedGenerationQueryExecutor = defaultQuery as unknown as ServedGenerationQueryExecutor,
): Promise<ChartServedGeneration> {
  const requested = assetIds === null ? null : [...new Set(assetIds)].sort()
  const { rows } = await query(RESOLVER_SQL, [chartId, requested])
  return chartServedGenerationFromRows(chartId, requested, rows)
}

/** Stable, textual identity for chart-level bindings (lifecycle tokens, overlay versions). */
export function servedGenerationIdentity(generation: ChartServedGeneration): string | null {
  return generation.served_build_ids.length ? `generation:${generation.generation_hash}` : null
}

export function resolvedRowsBuildId(generation: ChartServedGeneration, assetId: string): string | null {
  const asset = generation.assets[assetId]
  return asset?.state === 'resolved' ? asset.rows_build_id : null
}

/**
 * A row fence: one build id (legacy/public callers) or a served build set. Chart-level
 * consumers pass the set; single-writer tools may pass their own asset's rows build.
 */
export type BuildFence = string | readonly string[]

/** The declared `build_id` input shared by every tool that accepts a served-generation fence, so
 *  planned dispatch (which injects the overlay's served set) and composing callers use one shape. */
/**
 * Declared as `string` (the canonical scalar spelling) although the handlers also accept an array of
 * build UUIDs: the derived input contracts of every binding that declares this input (and so the
 * capability content hash and the acceptance lineage) pin that type, and changing it would move them
 * for no behavioral gain. Frozen so no consumer can mutate the one shared declaration.
 */
export const BUILD_FENCE_INPUT = Object.freeze({
  type: 'string',
  description: "Served-generation build fence: one build UUID or an array of them. Composing callers and inquiry-dispatched calls carry the chart's served build set; a standalone call that omits it reads the chart's current rows unfenced.",
} as const)

/**
 * The three states a build-fence argument can resolve to (R3 boundary, native ruling
 * "explicit-empty build-fence semantics"). These are NOT interchangeable:
 *
 * - `absent`: the caller supplied no fence at all (`undefined`/`null`/`''`). Reading
 *   unfenced ("current rows") is a legitimate, long-standing fallback for this state.
 * - `resolved`: the caller supplied a fence that normalizes to one or more build ids.
 *   Bind it and read fenced.
 * - `explicit_empty`: the caller supplied a fence value (an array, or a scalar that
 *   normalizes away) that resolves to ZERO build ids. This is NOT the same as absent —
 *   binding `build_id = ANY($n::uuid[])` to `[]` matches zero rows, which looks exactly
 *   like "no evidence exists" when the real problem is "the fence itself could not be
 *   established." Every caller MUST branch on this state explicitly rather than folding
 *   it into either of the other two — see `describeBuildFence` for the callers' shared
 *   refusal/disclosure vocabulary.
 */
export type BuildFenceState =
  | { readonly kind: 'absent' }
  | { readonly kind: 'resolved'; readonly build_ids: readonly string[] }
  | { readonly kind: 'explicit_empty' }

/**
 * Classify a raw build-fence argument into its three distinguishable states. This is the
 * ONLY place a `build_id`-shaped value should be normalized — callers branch on `.kind`,
 * they never coerce the result back into a bare `string[] | null` (that shape cannot
 * distinguish `resolved: []`-that-should-never-happen from `explicit_empty`, which is
 * exactly the defect class this type exists to close).
 */
export function classifyBuildFence(value: unknown): BuildFenceState {
  if (value === null || value === undefined || value === '') return { kind: 'absent' }
  // Canonical (sorted, de-duplicated) so equal fences produce equal cache keys; any scalar a
  // caller supplies is fenced as text rather than silently dropped.
  const items = Array.isArray(value) ? value : [value]
  const normalized = [...new Set(items.filter((item) => item !== null && item !== undefined && item !== '').map(String))].sort()
  return normalized.length > 0 ? { kind: 'resolved', build_ids: normalized } : { kind: 'explicit_empty' }
}

/**
 * Standard refusal payload for an EVIDENTIARY caller that received an explicit-empty
 * fence: never proceeds unfenced, never binds to an empty array. Distinct from
 * `no_served_generation` (this session's earlier, internally-resolved-generation refusal)
 * because the failure mode is different — here a CALLER supplied a fence value, not the
 * server's own generation resolver.
 */
export function explicitEmptyBuildFenceRefusal(toolName: string, chartId: string | undefined): {
  content: { error: string; code: 'explicit_empty_build_fence'; chart_id: string | undefined }
  is_error: true
} {
  return {
    content: {
      error: `${toolName}: build_id was supplied but normalized to zero build ids; refusing rather than reading unfenced or matching zero rows.`,
      code: 'explicit_empty_build_fence',
      chart_id: chartId,
    },
    is_error: true,
  }
}

/**
 * Thrown by an internal helper (address_resolver.ts, register_d9/d10's grading helpers,
 * significator_condition.ts, reading_checklist.ts) that receives an explicit-empty build
 * fence. These helpers sit deep inside already-fenced composite tools whose own
 * `resolveChartServedGeneration` gate guarantees a non-empty fence by the time it reaches
 * here — so this should never fire in practice — but it exists so a future caller that
 * violates that invariant fails loudly instead of silently regressing to the "bind to []
 * and match zero rows" defect. Callers already wrap these helpers in try/catch for other
 * failure modes; this class lets that same catch distinguish an explicit-empty fence from
 * a generic error rather than reporting a plain "unavailable".
 */
export class ExplicitEmptyBuildFenceError extends Error {
  constructor(source: string) {
    super(`${source}: build fence was supplied but normalized to zero build ids; refusing rather than reading unfenced or matching zero rows.`)
    this.name = 'ExplicitEmptyBuildFenceError'
  }
}

/**
 * Resolve an internal, already-should-be-non-empty `BuildFence` to a plain array or
 * `null` (absent). Throws `ExplicitEmptyBuildFenceError` on an explicit-empty fence
 * rather than ever returning `[]` — see the class doc above for why this case should be
 * structurally unreachable for its callers, and why it still must not degrade silently.
 */
export function resolvedBuildFenceIds(value: unknown, source: string): string[] | null {
  const fence = classifyBuildFence(value)
  if (fence.kind === 'explicit_empty') throw new ExplicitEmptyBuildFenceError(source)
  return fence.kind === 'resolved' ? [...fence.build_ids] : null
}
