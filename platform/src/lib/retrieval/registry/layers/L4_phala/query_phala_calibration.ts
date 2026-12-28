/**
 * query_phala_calibration — L4 Phala Calibration Tools
 * ======================================================
 * Bundles the remaining L4 per-chart calibration/quality capabilities:
 *
 *   query_auspicious_windows  — ph_muhurta (phala_muhurta, 100 rows)
 *   query_spillover_cascades  — ph_sankrama (phala_sankrama, 73 rows)
 *   query_falsifiers          — ph_pramana (phala_pramana, 150 rows)
 *   query_anomaly_flags       — ph_sodhana (phala_sodhana, 200 rows)
 *   query_remedy_program      — ph_pratikara (phala_mitigation, count unknown)
 *   query_cleansed_anchors    — ph_suddha_sodhana (phala_suddha_sodhana, count unknown)
 *   query_rectification       — ph_rectification (phala_rectification, ~185 candidates)
 *
 * Chart-agnostic: no native chart_id defaults (principle #14).
 */

import {
  ANOMALY_SEVERITY_ORDER,
  CLEANLINESS_ATTENTION_ORDER,
  OBSTRUCTION_SEVERITY_ORDER,
  WINDOW_STATUS_ACTIONABILITY_ORDER,
  salienceRank,
} from './salience_order'
import type { CapabilityDescriptor } from '../../types'
import { query } from '@/lib/db/client'

/**
 * The structural response describes the method even if the stored build
 * predates containment. An unexamined event count is unknown.
 * Do not deserialize the legacy best row as serving evidence.
 */
export interface JudgmentFlags {
  calibration_state: 'structural'
  lel_event_count: null
  load_bearing: false
  rectification_basis: 'sign_stability_only'
  events_examined: false
}

// ── query_auspicious_windows ──────────────────────────────────────────────────

export const queryAuspiciousWindowsCapability: CapabilityDescriptor = {
  uri:   'marsys://tool/L4/query_auspicious_windows',
  type:  'tool',
  layer: 'L4',
  name:  'query_auspicious_windows',

  description: [
    'Returns personalized auspicious windows for a chart from phala_muhurta (ph_muhurta).',
    'Source: phala_muhurta (100 rows — chart-scored muhurta windows).',
    'Windows are scored by panchanga quality + chart personalization.',
    'Filter by date range and action_class. emits_references: linked_anchor_id back to phala_anchors.',
  ].join(' '),

  scope: 'per_chart',
  archetype: 'temporal',
  traversal_level: 'L-SIGNAL',
  tool_role: 'leaf',
  emits_references: true,
  // Corrected: no fact identifier is selected, so no drill to L1 is possible from a served
  // row. An unearned signal (§N.8).
  grounds_to: { l1_fact_ids: false },
  lel_capable: false,

  required_inputs: ['chart_id'],

  input_schema: {
    chart_id: { type: 'string', description: 'Chart UUID (<chart_uuid>). Required.', required: true },
    date_from: { type: 'string', description: 'Start date (ISO 8601).' },
    date_to: { type: 'string', description: 'End date (ISO 8601).' },
    action_class: { type: 'string', description: 'Action class: marriage|travel|business|medical|education|ceremony.' },
  },

  llm_hints: { agentic: { cost_class: 'cheap', cacheable: true }, bulk_context: { pre_fetch_priority: 22 } },

  async handler(args: Record<string, unknown>, _ctx: unknown) {
    const chart_id = args['chart_id'] as string
    if (!chart_id) return { content: { error: 'chart_id is required' }, is_error: true }

    const date_from    = args['date_from'] as string | undefined
    const date_to      = args['date_to'] as string | undefined
    const action_class = args['action_class'] as string | undefined

    try {
      const conds: string[] = ['chart_id = $1']
      const params: unknown[] = [chart_id]
      let p = 2

      if (date_from)    { conds.push(`window_end >= $${p++}`);    params.push(date_from) }
      if (date_to)      { conds.push(`window_start <= $${p++}`);  params.push(date_to) }
      if (action_class) { conds.push(`action_class = $${p++}`);   params.push(action_class) }

      const sql = `
        SELECT muhurta_id, action_class, window_start, window_end,
               hora_lord, panchanga_score, chart_personalization_score,
               personal_adversity_penalty, composite_quality,
               window_quality_verdict, verdict_reason,
               linked_anchor_id, classical_citation
        FROM phala_muhurta
        WHERE ${conds.join(' AND ')}
        ORDER BY composite_quality DESC NULLS LAST
        LIMIT 100
      `

      const result = await query(sql, params)
      const anchorRefs = [...new Set(
        (result.rows as Array<{ linked_anchor_id?: string }>)
          .map(r => r.linked_anchor_id)
          .filter(Boolean) as string[]
      )]

      return {
        content: { chart_id, windows: result.rows, count: result.rows.length, anchor_id_refs: anchorRefs, filters: { date_from, date_to, action_class } },
        is_error: false,
      }
    } catch (err) {
      return { content: { error: String(err), chart_id }, is_error: true }
    }
  },
}

// ── query_spillover_cascades ──────────────────────────────────────────────────

export const querySpilloverCascadesCapability: CapabilityDescriptor = {
  uri:   'marsys://tool/L4/query_spillover_cascades',
  type:  'tool',
  layer: 'L4',
  name:  'query_spillover_cascades',

  description: [
    'Returns cross-domain spillover cascades for a chart from phala_sankrama (ph_sankrama).',
    'Source: phala_sankrama (73 rows — A→B→C domain cascade dynamics).',
    'Models how activation in one domain propagates to others.',
    'Returns conflict chains, trajectory vectors, and mitigation routing.',
    'emits_references: anchor_id back to phala_anchors.',
  ].join(' '),

  scope: 'per_chart',
  archetype: 'cross_domain',
  traversal_level: 'L-DOMAIN',
  tool_role: 'leaf',
  emits_references: true,
  // Corrected: no fact identifier is selected, so no drill to L1 is possible from a served
  // row. An unearned signal (§N.8).
  grounds_to: { l1_fact_ids: false },
  lel_capable: false,

  required_inputs: ['chart_id'],

  input_schema: {
    chart_id: { type: 'string', description: 'Chart UUID (<chart_uuid>). Required.', required: true },
    source_domain: { type: 'string', description: 'Filter by source domain of cascade.' },
    target_domain: { type: 'string', description: 'Filter by target domain of cascade.' },
  },

  llm_hints: { agentic: { cost_class: 'cheap', cacheable: true }, bulk_context: { pre_fetch_priority: 25 } },

  async handler(args: Record<string, unknown>, _ctx: unknown) {
    const chart_id = args['chart_id'] as string
    if (!chart_id) return { content: { error: 'chart_id is required' }, is_error: true }

    const source_domain = args['source_domain'] as string | undefined
    const target_domain = args['target_domain'] as string | undefined

    try {
      const conds: string[] = ['chart_id = $1']
      const params: unknown[] = [chart_id]
      let p = 2

      if (source_domain) { conds.push(`source_domain = $${p++}`); params.push(source_domain) }
      if (target_domain) { conds.push(`target_domain = $${p++}`); params.push(target_domain) }

      const sql = `
        SELECT sankrama_id, source_anchor_id, cdlm_cell_id,
               source_domain, target_domain, relationship_type,
               linkage_strength, asymmetry_score, mechanism_text,
               source_window_start, source_window_end,
               projected_window_start, projected_window_end, projected_peak_date,
               cascade_depth, trajectory, mitigation_ref,
               spillover_confidence, confidence_basis, falsifier
        FROM phala_sankrama
        WHERE ${conds.join(' AND ')}
        ORDER BY linkage_strength DESC NULLS LAST
      `

      const result = await query(sql, params)
      const anchorRefs = [...new Set(
        (result.rows as Array<{ source_anchor_id?: string }>)
          .map(r => r.source_anchor_id)
          .filter(Boolean) as string[]
      )]

      return {
        content: { chart_id, cascades: result.rows, count: result.rows.length, anchor_id_refs: anchorRefs, filters: { source_domain, target_domain } },
        is_error: false,
      }
    } catch (err) {
      return { content: { error: String(err), chart_id }, is_error: true }
    }
  },
}

// ── query_falsifiers ──────────────────────────────────────────────────────────

export const queryFalsifiersCapability: CapabilityDescriptor = {
  uri:   'marsys://tool/L4/query_falsifiers',
  type:  'tool',
  layer: 'L4',
  name:  'query_falsifiers',

  description: [
    'Returns machine-evaluable falsifiers for L4 predictions from phala_pramana (ph_pramana).',
    'Source: phala_pramana (150 rows — one falsifier per predictive anchor).',
    'Each row defines a testable falsifier + observable criteria + window status.',
    'emits_references: anchor_id refs back to phala_anchors; lel_entry_id / linked_sodhana_id where present.',
  ].join(' '),

  scope: 'per_chart',
  archetype: 'calibration',
  traversal_level: 'L-SIGNAL',
  tool_role: 'quality',
  emits_references: true,
  // Corrected: no fact identifier is selected, so no drill to L1 is possible from a served
  // row. An unearned signal (§N.8).
  grounds_to: { l1_fact_ids: false },
  lel_capable: false,

  required_inputs: ['chart_id'],

  input_schema: {
    chart_id: { type: 'string', description: 'Chart UUID (<chart_uuid>). Required.', required: true },
  },

  llm_hints: { agentic: { cost_class: 'cheap', cacheable: true }, bulk_context: { pre_fetch_priority: 28 } },

  async handler(args: Record<string, unknown>, _ctx: unknown) {
    const chart_id = args['chart_id'] as string
    if (!chart_id) return { content: { error: 'chart_id is required' }, is_error: true }

    try {
      const sql = `
        SELECT pramana_id, anchor_id, evidence_type, evidence_strength_label,
               falsifier_text, observable_criteria_jsonb, window_status,
               lel_entry_id, linked_sodhana_id, source_citation
        FROM phala_pramana
        WHERE chart_id = $1
        ORDER BY ${salienceRank('window_status', WINDOW_STATUS_ACTIONABILITY_ORDER)}, pramana_id
      `

      const result = await query(sql, [chart_id])
      const anchorRefs = [...new Set(
        (result.rows as Array<{ anchor_id?: string }>).map(r => r.anchor_id).filter(Boolean) as string[]
      )]

      return {
        content: {
          chart_id,
          falsifiers: result.rows, falsifier_count: result.rows.length,
          anchor_id_refs: anchorRefs,
          provenance: { tables: ['phala_pramana'] },
        },
        is_error: false,
      }
    } catch (err) {
      return { content: { error: String(err), chart_id }, is_error: true }
    }
  },
}

// ── query_anomaly_flags ───────────────────────────────────────────────────────

export const queryAnomalyFlagsCapability: CapabilityDescriptor = {
  uri:   'marsys://tool/L4/query_anomaly_flags',
  type:  'tool',
  layer: 'L4',
  name:  'query_anomaly_flags',

  description: [
    'Returns anomaly flags from the L4 anomaly registry (phala_sodhana, ph_sodhana).',
    'Source: phala_sodhana (200 rows — anomaly detector output).',
    'Each row carries an anomaly_type, anomaly_severity, the detected_field,',
    'expected vs observed values, leakage_class, and a recommendation.',
    'emits_references: anchor_id refs back to phala_anchors.',
  ].join(' '),

  scope: 'per_chart',
  archetype: 'calibration',
  traversal_level: 'L-SIGNAL',
  tool_role: 'quality',
  emits_references: true,
  grounds_to: { l1_fact_ids: false },
  lel_capable: false,

  required_inputs: ['chart_id'],

  input_schema: {
    chart_id: { type: 'string', description: 'Chart UUID (<chart_uuid>). Required.', required: true },
    anomaly_type: {
      type: 'string',
      description: 'Filter by anomaly_type (free-text detector label as stored on phala_sodhana).',
    },
  },

  llm_hints: { agentic: { cost_class: 'cheap', cacheable: true }, bulk_context: { pre_fetch_priority: 30 } },

  async handler(args: Record<string, unknown>, _ctx: unknown) {
    const chart_id = args['chart_id'] as string
    if (!chart_id) return { content: { error: 'chart_id is required' }, is_error: true }

    const anomaly_type = args['anomaly_type'] as string | undefined

    try {
      const conds: string[] = ['chart_id = $1']
      const params: unknown[] = [chart_id]
      let p = 2

      if (anomaly_type) { conds.push(`anomaly_type = $${p++}`); params.push(anomaly_type) }

      const sql = `
        SELECT sodhana_id, anchor_id, anomaly_type, anomaly_severity,
               detected_field, expected_value_text, observed_value_text,
               leakage_class, recommendation_text, auto_action
        FROM phala_sodhana
        WHERE ${conds.join(' AND ')}
        ORDER BY ${salienceRank('anomaly_severity', ANOMALY_SEVERITY_ORDER)}, anomaly_type
      `

      const result = await query(sql, params)
      const anchorRefs = [...new Set(
        (result.rows as Array<{ anchor_id?: string }>).map(r => r.anchor_id).filter(Boolean) as string[]
      )]

      return {
        content: { chart_id, anomalies: result.rows, count: result.rows.length, anchor_id_refs: anchorRefs, filters: { anomaly_type } },
        is_error: false,
      }
    } catch (err) {
      return { content: { error: String(err), chart_id }, is_error: true }
    }
  },
}

// ── query_remedy_program ──────────────────────────────────────────────────────

const MITIGATION_MAX_LIMIT = 50

export const queryRemedyProgramCapability: CapabilityDescriptor = {
  uri:   'marsys://tool/L4/query_remedy_program',
  type:  'tool',
  layer: 'L4',
  name:  'query_remedy_program',

  description: [
    'Returns the managed remedy program for a chart from phala_mitigation (ph_pratikara).',
    'Source: phala_mitigation (count unknown — treated as sparse).',
    'Rows are intensity-tiered, proportionality-justified, and muhurta-timed.',
    'emits_references: linked_anchor_id back to phala_anchors; obstruction_id ties the obstruction.',
  ].join(' '),

  scope: 'per_chart',
  archetype: 'rich_relational',
  traversal_level: 'L-DOMAIN',
  tool_role: 'leaf',
  emits_references: true,
  // Corrected: no fact identifier is selected, so no drill to L1 is possible from a served
  // row. An unearned signal (§N.8).
  grounds_to: { l1_fact_ids: false },
  lel_capable: false,

  required_inputs: ['chart_id'],

  input_schema: {
    chart_id: { type: 'string', description: 'Chart UUID (<chart_uuid>). Required.', required: true },
    intensity_tier: {
      type: 'string',
      description: 'Filter by intensity_tier (free-text tier label as stored on phala_mitigation).',
    },
    domain: {
      type: 'string',
      description: 'Filter remedies by the domain of their linked phala_anchors row.',
    },
    limit:  { type: 'number', description: `Max rows (default ${MITIGATION_MAX_LIMIT}, max ${MITIGATION_MAX_LIMIT}).` },
    offset: { type: 'number', description: 'Pagination offset (default 0).' },
  },

  llm_hints: { agentic: { cost_class: 'cheap', cacheable: true }, bulk_context: { pre_fetch_priority: 35 } },

  async handler(args: Record<string, unknown>, _ctx: unknown) {
    const chart_id = args['chart_id'] as string
    if (!chart_id) return { content: { error: 'chart_id is required' }, is_error: true }

    const intensity_tier = args['intensity_tier'] as string | undefined
    const domain = args['domain'] as string | undefined
    // WP-1.3j budget discipline (F-L10-024): phala_mitigation is NOT sparse — it holds
    // 600+ rows/chart. The prior handler returned the FULL unbounded set; now bounded.
    const limit  = Math.min(Math.max(Number(args['limit'] ?? MITIGATION_MAX_LIMIT), 1), MITIGATION_MAX_LIMIT)
    const offset = Math.max(Number(args['offset'] ?? 0), 0)

    try {
      const conds: string[] = ['chart_id = $1']
      const params: unknown[] = [chart_id]
      let p = 2

      if (intensity_tier) { conds.push(`intensity_tier = $${p++}`); params.push(intensity_tier) }
      if (domain) {
        conds.push(`EXISTS (
          SELECT 1
          FROM phala_anchors a
          WHERE a.chart_id = phala_mitigation.chart_id
            AND a.anchor_id = phala_mitigation.linked_anchor_id
            AND a.domain = $${p++}
        )`)
        params.push(domain)
      }
      const where = conds.join(' AND ')

      const sql = `
        SELECT mitigation_id, linked_anchor_id, obstruction_id,
               afflicting_graha, obstruction_severity, intensity_tier,
               program_jsonb, tradition_options_jsonb, cross_tradition_corroboration,
               recommended_tier_jsonb, proportionality_basis,
               initiation_muhurta_ref,
               to_char(window_start, 'YYYY-MM-DD') AS window_start,
               to_char(window_end, 'YYYY-MM-DD') AS window_end,
               to_char(re_evaluation_date, 'YYYY-MM-DD') AS re_evaluation_date,
               classical_citation
        FROM phala_mitigation
        WHERE ${where}
        ORDER BY ${salienceRank('obstruction_severity', OBSTRUCTION_SEVERITY_ORDER)}, intensity_tier, mitigation_id
        LIMIT $${p} OFFSET $${p + 1}
      `

      const [result, countRes] = await Promise.all([
        query(sql, [...params, limit, offset]),
        query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM phala_mitigation WHERE ${where}`, params),
      ])
      const total_matching = Number(countRes.rows[0]?.total ?? 0)
      const anchorRefs = [...new Set(
        (result.rows as Array<{ linked_anchor_id?: string }>)
          .map(r => r.linked_anchor_id)
          .filter(Boolean) as string[]
      )]
      return {
        content: {
          chart_id, remedies: result.rows, count: result.rows.length,
          total_matching,
          more_available: offset + result.rows.length < total_matching,
          anchor_id_refs: anchorRefs,
          filters: { intensity_tier, domain, limit, offset },
        },
        is_error: false,
      }
    } catch (err) {
      return { content: { error: String(err), chart_id }, is_error: true }
    }
  },
}

// ── query_cleansed_anchors ────────────────────────────────────────────────────

export const queryCleasedAnchorsCapability: CapabilityDescriptor = {
  uri:   'marsys://tool/L4/query_cleansed_anchors',
  type:  'tool',
  layer: 'L4',
  name:  'query_cleansed_anchors',

  description: [
    'Returns cleansed anchor disposition rows from phala_suddha_sodhana (ph_suddha_sodhana).',
    'Source: phala_suddha_sodhana (count unknown — one row per phala_anchors entry).',
    'Filter by cleanliness_status (free-text status as stored).',
    'revision_approved_by is always NULL — native sign-off required for approvals.',
    'emits_references: anchor_id back to phala_anchors.',
  ].join(' '),

  scope: 'per_chart',
  archetype: 'calibration',
  traversal_level: 'L-SIGNAL',
  tool_role: 'quality',
  emits_references: true,
  grounds_to: { l1_fact_ids: false },
  lel_capable: false,

  required_inputs: ['chart_id'],

  input_schema: {
    chart_id: { type: 'string', description: 'Chart UUID (<chart_uuid>). Required.', required: true },
    cleanliness_status: {
      type: 'string',
      description: 'Filter by cleanliness_status (free-text status as stored on phala_suddha_sodhana).',
    },
  },

  llm_hints: { agentic: { cost_class: 'cheap', cacheable: true }, bulk_context: { pre_fetch_priority: 40 } },

  async handler(args: Record<string, unknown>, _ctx: unknown) {
    const chart_id = args['chart_id'] as string
    if (!chart_id) return { content: { error: 'chart_id is required' }, is_error: true }

    const cleanliness_status = args['cleanliness_status'] as string | undefined

    try {
      const conds: string[] = ['chart_id = $1']
      const params: unknown[] = [chart_id]
      let p = 2

      if (cleanliness_status) { conds.push(`cleanliness_status = $${p++}`); params.push(cleanliness_status) }

      const sql = `
        SELECT entry_id, anchor_id, cleanliness_status,
               critical_flag_count, major_flag_count, minor_flag_count,
               flag_ids_jsonb, staged_revision_jsonb,
               revision_approved_by, revision_applied_at,
               confidence_delta_if_applied, magnitude_delta_if_applied
        FROM phala_suddha_sodhana
        WHERE ${conds.join(' AND ')}
        ORDER BY ${salienceRank('cleanliness_status', CLEANLINESS_ATTENTION_ORDER)}, critical_flag_count DESC, anchor_id
      `

      const result = await query(sql, params)
      const anchorRefs = [...new Set(
        (result.rows as Array<{ anchor_id?: string }>).map(r => r.anchor_id).filter(Boolean) as string[]
      )]

      return {
        content: {
          chart_id,
          cleansed_rows: result.rows, count: result.rows.length,
          anchor_id_refs: anchorRefs,
          note: 'revision_approved_by is always NULL — native sign-off required.',
          filters: { cleanliness_status },
        },
        is_error: false,
      }
    } catch (err) {
      return { content: { error: String(err), chart_id }, is_error: true }
    }
  },
}

// ── query_rectification ───────────────────────────────────────────────────────

export const queryRectificationCapability: CapabilityDescriptor = {
  uri:   'marsys://tool/L4/query_rectification',
  type:  'tool',
  layer: 'L4',
  name:  'query_rectification',

  description: [
    'Returns birth-time rectification candidates from phala_rectification (ph_rectification).',
    'Expected: ~185 candidates/chart (±90 min range, 5-min steps × 5 ayanamshas).',
    'D43 NO-AUTO-OVERRIDE. Sign stability only. Birth time is not estimated.',
    'Default primary reading lahiri_chitrapaksha. Pass "all" for all five conventions.',
    'Bounded (LIMIT ≤50) with a disclosed total + offset pagination.',
    'emits_references: false (rectification is a meta-analysis, not a signal reference).',
  ].join(' '),

  scope: 'per_chart',
  archetype: 'calibration',
  traversal_level: 'L-SIGNAL',
  tool_role: 'quality',
  emits_references: false,
  grounds_to: { l1_fact_ids: false },
  lel_capable: false,

  required_inputs: ['chart_id'],

  input_schema: {
    chart_id: { type: 'string', description: 'Chart UUID (<chart_uuid>). Required.', required: true },
    ayanamsha_id: { type: 'string', description: "Ayanamsha (default: 'lahiri_chitrapaksha', the primary reading). Stored id or short code (lahiri | kp | raman | surya_siddhanta | true_chitra). Pass \"all\" for the explicit raw five-ayanamsha candidate list." },
    top_k: { type: 'number', description: 'Max candidates to return (default: 50, max: 50).' },
    offset: { type: 'number', description: 'Pagination offset (default: 0).' },
  },

  llm_hints: { agentic: { cost_class: 'medium', cacheable: true }, bulk_context: { pre_fetch_priority: 45 } },

  async handler(args: Record<string, unknown>, _ctx: unknown) {
    const chart_id = args['chart_id'] as string
    if (!chart_id) return { content: { error: 'chart_id is required' }, is_error: true }

    // WP-1.3j serving-bug fix (F-L10-025): phala_rectification stores SHORT ayanamsha codes
    // (lahiri, kp, raman, surya_siddhanta, true_chitra) — NOT the L1 long form
    // 'lahiri_chitrapaksha'. The prior handler forced ayanamsha_id = DEFAULT_AYANAMSHA
    // ('lahiri_chitrapaksha'), which matched ZERO rows despite 185 real candidates/chart.
    // Fix: ayanamsha_id is now an optional filter (omit → all ayanamshas). Accept the long
    // form as a convenience alias for its short code so an L1-shaped caller still resolves.
    const AY_LONG_TO_SHORT: Record<string, string> = {
      lahiri_chitrapaksha: 'lahiri', lahiri: 'lahiri',
      krishnamurti: 'kp', kp: 'kp',
      raman: 'raman',
      surya_siddhanta_classical: 'surya_siddhanta', surya_siddhanta: 'surya_siddhanta',
      true_chitra: 'true_chitra',
    }
    const requested = String(args['ayanamsha_id'] ?? '').toLowerCase()
    const rawAyanamsha = requested === 'all' ? '' : requested
    if (rawAyanamsha && !Object.hasOwn(AY_LONG_TO_SHORT, rawAyanamsha)) {
      return { content: { error: 'Unsupported ayanamsha' }, is_error: true }
    }
    if (!Number.isSafeInteger(args['top_k'] ?? 50) || !Number.isSafeInteger(args['offset'] ?? 0)) {
      return { content: { error: 'Integer pagination required' }, is_error: true }
    }
    const ayanamsha_id = rawAyanamsha ? (AY_LONG_TO_SHORT[rawAyanamsha] ?? rawAyanamsha) : null
    const top_k        = Math.min(Math.max(Number(args['top_k'] ?? 50), 1), 50)
    const offset       = Math.max(Number(args['offset'] ?? 0), 0)

    try {
      const conds: string[] = ['chart_id = $1']
      const qp: unknown[] = [chart_id]
      let cp = 2
      if (ayanamsha_id) { conds.push(`ayanamsha_id = $${cp++}`); qp.push(ayanamsha_id) }
      const rectWhere = conds.join(' AND ')

      const sql = `WITH filtered AS (
          SELECT id, candidate_birth_utc AT TIME ZONE 'UTC' AS candidate_utc,
                 offset_minutes, ayanamsha_id, lagna_sign, lagna_longitude_deg,
                 lagna_degree_in_sign, lagna_stable, scored_at
          FROM phala_rectification WHERE ${rectWhere}
        ), page AS (
          SELECT id, to_char(candidate_utc, 'YYYY-MM-DD') AS candidate_birth_date,
                 to_char(candidate_utc, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS candidate_birth_utc,
                 offset_minutes, ayanamsha_id, lagna_sign, lagna_longitude_deg,
                 lagna_degree_in_sign, lagna_stable, to_char(scored_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS scored_date
          FROM filtered ORDER BY offset_minutes, ayanamsha_id LIMIT $${cp} OFFSET $${cp + 1}
        )
        SELECT (SELECT COUNT(*) FROM filtered)::text AS total,
               COALESCE(jsonb_agg(page ORDER BY offset_minutes, ayanamsha_id), '[]'::jsonb) AS candidates
        FROM page`
      const { rows } = await query<{ total: string, candidates: unknown[] }>(sql, [...qp, top_k, offset])
      const total_matching = Number(rows[0]?.total ?? 0)
      const candidates = rows[0]?.candidates ?? []
      return {
        content: {
          chart_id, ayanamsha_id, method: 'sign_stability_only', freshness: 'unverified',
          status: total_matching ? 'not_estimated' : 'unavailable',
          candidates_basis: ayanamsha_id === 'lahiri'
            ? 'Lahiri (lahiri_chitrapaksha), the primary reading'
            : ayanamsha_id ? `${ayanamsha_id} only (cross-check)` : 'raw rows for all five ayanamshas',
          candidates, count: candidates.length, total_matching,
          more_available: offset + candidates.length < total_matching,
          judgment_flags: { load_bearing: false, calibration_state: 'structural', lel_event_count: null,
            rectification_basis: 'sign_stability_only', events_examined: false } satisfies JudgmentFlags,
          non_discriminating: true,
          non_discriminating_note: 'Time order only. Sign stability cannot identify the birth minute.',
          override_note: 'D43 NO-AUTO-OVERRIDE. Recorded time unchanged.',
          filters: { ayanamsha_id, top_k, offset },
        },
        is_error: false,
      }
    } catch {
      return { content: { error: 'Structural scan unavailable', chart_id }, is_error: true }
    }
  },
}
