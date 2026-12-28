/**
 * L1 retrieval: Vimshottari (+ multi-system) dasha periods
 * Source: chart_dashas table (not chart_facts)
 * Tool: marsys://tool/L1/get_dashas
 *
 * R5 W1 (dasha_query lane, design §18/§21/§25, E-5 "temporal facets are load-bearing"):
 * adds the three mandatory facets design §1/§18 calls for — system (default vimshottari),
 * level (default cap = 3: Maha/Antar/Pratyantar), window (default now±5y) — on top of the
 * W0a P1 fix (as_of_date correctly gates the containment filter; NOT reverted here, only
 * made composable with the new facets). Design §18 line 92 / §475 (E-5): dasha_query must
 * NEVER serve unwindowed; (system, level-cap, date-range) required, defaulting to
 * vimshottari / 3 levels / ±5y. Gate target: system=vimshottari, level=Maha ("1"),
 * as_of=today, ayanamsha_id=lahiri_chitrapaksha → ≤1KB in ONE call.
 *
 * F-93: `ayanamsha_id` now defaults server-side to `DEFAULT_AYANAMSHA` ('lahiri_chitrapaksha',
 * `../../constants`) the same way `system`/`level`/`window` already default — omitting it no
 * longer returns one row per ayanamsha. An explicit `ayanamsha_id` is still validated against
 * the stored ayanamshas (`invalid_ayanamsha_id` on a bad value; PR-2: via the shared resolver, aliases normalise, "all" is the pooled opt-out). Pass `ayanamsha_id` only
 * when a non-canonical ayanamsha is actually wanted. Closes the gap flagged at R5 W1 (below,
 * historical) and the wrong-ayanamsha-reaches-the-model failure mode from DIAGNOSIS/F-93.
 */
import type { CapabilityDescriptor } from '../../types'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { DrillPointer, JudgmentFlagEntry } from '../../../envelope'
import { judgmentFlag } from '../../../envelope'
import { query } from '@/lib/db/client'
import { ZODIAC_SIGNS } from '../../../address_resolver'
import { grahaCodeOf, grahaIdentityOf } from '@/lib/brahmagyan/grahaIdentity'
import { REAL_AYANAMSHAS } from '@/lib/vidhi/ayanamsha_variation'
import { resolveHandlerAyanamsha, pushAyanamshaFilter, ayanamshaServeOrderBy, ayanamshaScopeEcho } from '../../handler_ayanamsha'
import { InvalidAyanamshaError } from '../../../chart_facts_helpers'
import { resolveKpFrameAyanamsha, pushMixedKpSystemAyanamshaFilter, isKpDashaRow, mixedKpSystemEcho, KP_FRAME_DASHA_SYSTEM } from '../../handler_ayanamsha'
import { KP_FRAME_AYANAMSHA, KP_FRAME_LABEL } from '../../../kp_frame'
import { INVARIANT_AYANAMSHA } from '../../constants'
import { CROSS_CHECK_KEY } from '../../../ayanamsha_cross_check'
import { fetchIdentityCrossCheck } from '../../../ayanamsha_cross_check_reads'
import { } from '../../constants'
import { DASHA_SCUS } from '../../knowledge/editorial'
import { loadInquiryLifecycleSigningKeyRing, type InquiryLifecycleSigningKeyRing } from '@/lib/vidhi/inquiry/lifecycle_token'
import { resolveChartServedGeneration, servedReceiptRunAdmitsSql, servedRowsBuildIdSql, summarizeServedGenerationCause, type ServedGenerationCauseSummary } from '../../generation/served_generation'

// The 7 dasha systems actually written to chart_dashas.system_id (verified live, both charts:
// native 482012f1 + Abhinandan 1c826d5a). NOTE: this replaces a stale doc claim (Narayana/Shoola
// never landed; Mudda/Naisargika did) — description below now matches ground truth, not the
// pre-R5 aspirational list.
//
// R6 0e-dashameta (register V-12): 'vimshottari_kp' is an 8th, DISTINCT system_id — KP
// sub/sub-sub period rows used to be written under system_id='vimshottari' (differentiated
// only by the kp_sublevel column), which meant the default system=vimshottari facet silently
// served BOTH the classical Antardasha row and the KP sub-period row for the same level_n=2
// slot with divergent end dates. KP rows now live in their own system_id namespace so the
// default facet (and any caller who never heard of kp_sublevel) gets only classical rows;
// pass system="vimshottari_kp" explicitly to retrieve KP sub-lord chains.
const KNOWN_SYSTEMS = [
  'vimshottari', 'vimshottari_kp', 'yogini', 'ashtottari', 'chara_karaka', 'kalachakra', 'mudda', 'naisargika',
] as const

// chart_dashas stores only the five material ayanamshas. This is intentionally not
// an alias map: public aliases are normalized at the MCP boundary, while this
// primitive accepts only identifiers that can be persisted in this table.

// Case/spelling normalization for the `system` facet — accepts the actual system_id values,
// common uppercase spellings, and the classical/alias names a caller might reach for.
const SYSTEM_ALIAS: Record<string, string> = {
  vimshottari: 'vimshottari', VIMSHOTTARI: 'vimshottari',
  vimshottari_kp: 'vimshottari_kp', VIMSHOTTARI_KP: 'vimshottari_kp',
  kp: 'vimshottari_kp', KP: 'vimshottari_kp', kp_sub: 'vimshottari_kp', KP_SUB: 'vimshottari_kp',
  yogini: 'yogini', YOGINI: 'yogini',
  ashtottari: 'ashtottari', ASHTOTTARI: 'ashtottari',
  chara_karaka: 'chara_karaka', CHARA_KARAKA: 'chara_karaka',
  chara: 'chara_karaka', CHARA: 'chara_karaka', jaimini: 'chara_karaka', JAIMINI: 'chara_karaka',
  kalachakra: 'kalachakra', KALACHAKRA: 'kalachakra',
  mudda: 'mudda', MUDDA: 'mudda', annual: 'mudda',
  naisargika: 'naisargika', NAISARGIKA: 'naisargika',
}

function normalizeSystem(input: string): string | null {
  const direct = SYSTEM_ALIAS[input]
  if (direct) return direct
  const lower = SYSTEM_ALIAS[input.toLowerCase()]
  return lower ?? null
}

// ── SS N-362 (a): KP dasha chain joins the KP frame — helper (BEGIN) ──
// system=vimshottari_kp is the Moon's KP sub-period chain: KP content, so it is read at krishnamurti
// whatever ayanamsha_id/scope was passed (same rule as get_karakas system=kp). Same system precedence
// and alias vocabulary as the `system` facet below.
function requestsKpDashaSystem(args: Record<string, unknown>): boolean {
  const input = args.system ?? args.dasha_system ?? args.system_id
  return typeof input === 'string' && input.toLowerCase() !== 'all' && normalizeSystem(input) === 'vimshottari_kp'
}
// ── SS N-362 (a): helper (END) ──
// ── SS N-368 (2): helper (BEGIN) ── a multi-system page (system="all", or an unrecognised value, which the
// system facet below also serves unfiltered) contains the vimshottari_kp rows: they are read at krishnamurti
// and labelled, every other system keeps the requested/default ayanamsha (two-leg predicate, one statement).
function requestsAllDashaSystems(args: Record<string, unknown>): boolean {
  const input = args.system ?? args.dasha_system ?? args.system_id
  return typeof input === 'string' && input !== '' && (input.toLowerCase() === 'all' || normalizeSystem(input) === null)
}
// ── SS N-368 (2): helper (END) ──

// Level-name facet: chart_dashas.level_n runs 1..5 (Maha/Antar/Pratyantar/Sookshma/Prana).
const LEVEL_NAME_TO_N: Record<string, number> = {
  maha: 1, mahadasha: 1,
  antar: 2, antardasha: 2, bhukti: 2,
  pratyantar: 3, pratyantardasha: 3,
  sookshma: 4, sookshmadasha: 4,
  prana: 5, pranadasha: 5,
}

function normalizeLevel(input: string | number): number | null {
  if (typeof input === 'number') return Number.isFinite(input) ? input : null
  const n = LEVEL_NAME_TO_N[input.toLowerCase()]
  if (n !== undefined) return n
  const parsed = Number(input)
  return Number.isFinite(parsed) ? parsed : null
}

// R-43 / F-A11: `chart_dashas.lord_graha` holds the 9 classical graha display
// names for every system EXCEPT yogini, whose lords are deity names
// (Mangala/Pingala/…) — the deity a graha's natal condition is inherited
// through, not the graha itself. Same alias table as ga_dashas_writer.py's
// _YOGINI_DEITY_TO_GRAHA (derived from its YOGINI_SEQUENCE) — kept in sync by
// inspection, not imported, since this is a TS serving file with no Python
// dependency. Without this, the serve-side natal re-derivation below (which
// keys ONLY on the 9 graha names) resolves nothing for yogini's 83,740 rows
// and overwrites the writer's correctly-populated lord_natal_* with NULL.
const YOGINI_DEITY_TO_GRAHA_NAME: Record<string, string> = {
  Mangala: 'Moon', Pingala: 'Sun', Dhanya: 'Jupiter', Bhramari: 'Mars',
  Bhadrika: 'Mercury', Ulka: 'Saturn', Siddha: 'Venus', Sankata: 'Rahu',
}

const GRAHA_NAME_TO_FACT_SUBJECT: Record<string, string> = Object.fromEntries(
  ['Sun', 'Moon', 'Mars', 'Mercury', 'Jupiter', 'Venus', 'Saturn', 'Rahu', 'Ketu']
    .map(name => [name, grahaCodeOf(name)]),
)

/**
 * Resolve a chart_dashas.lord_graha value (classical graha name OR yogini
 * deity name) to its chart_facts fact_subject code, or undefined if
 * unrecognized. Exported for unit testing (no DB access required).
 */
export function factSubjectForLord(lordGraha: string | undefined): string | undefined {
  return GRAHA_NAME_TO_FACT_SUBJECT[YOGINI_DEITY_TO_GRAHA_NAME[lordGraha ?? ''] ?? lordGraha ?? '']
}

// `lord_graha` filter. chart_dashas.lord_graha stores Title-case names: the 9 graha names for the graha dasha
// systems, the 12 sign names for the rashi systems (chara_karaka / kalachakra / narayana) and the 8 deity names
// for yogini. The caller's string is RESOLVED to that stored form (graha code, alias or name through the shared
// graha vocabulary; a sign name; a yogini deity name, case-insensitive); it is never applied verbatim and never
// guessed. An unrecognised value is a structured error, not an empty page.
const YOGINI_DEITIES = Object.keys(YOGINI_DEITY_TO_GRAHA_NAME)
export const LORD_GRAHA_STORED_FORMS: readonly string[] = [
  'Sun', 'Moon', 'Mars', 'Mercury', 'Jupiter', 'Venus', 'Saturn', 'Rahu', 'Ketu',
  ...ZODIAC_SIGNS,
  ...YOGINI_DEITIES,
]

export function resolveLordGrahaFilter(input: string): { ok: true; stored: string } | { ok: false } {
  const raw = String(input ?? '').trim()
  if (!raw) return { ok: false }
  const key = raw.toLocaleLowerCase('en-US')
  const sign = ZODIAC_SIGNS.find(s => s.toLocaleLowerCase('en-US') === key)
  if (sign) return { ok: true, stored: sign }
  const deity = YOGINI_DEITIES.find(d => d.toLocaleLowerCase('en-US') === key)
  if (deity) return { ok: true, stored: deity }
  try {
    const identity = grahaIdentityOf(raw)
    if (!identity.roles.includes('graha')) return { ok: false }
    const stored = identity.canonical_label.replace(/ \(.*\)$/, '')   // "Rahu (true node)" -> the stored "Rahu"
    return LORD_GRAHA_STORED_FORMS.includes(stored) ? { ok: true, stored } : { ok: false }
  } catch {
    return { ok: false }                                                  // unknown or ambiguous (e.g. "node")
  }
}

// ── fields projection (design §3 `select` idiom — "projection, the 63KB killer") ──
// chart_dashas carries ~40 columns/row (citation strings, verification metadata, jsonb
// blobs) — a single unprojected row already runs ~2KB serialized, which alone busts the
// W1 gate target ("current dasha lookup <=1KB, ONE call"). Default to a compact fact-card
// projection; `fields=all` (or an explicit column list) opts back into the full row.
const COMPACT_FIELDS = [
  'dasha_row_id', 'ayanamsha_id', 'system_id', 'level_n', 'parent_row_id',
  'lord_graha', 'lord_sign', 'start_date', 'end_date', 'sandhi_flag',
  'lord_natal_house_d1', 'lord_natal_sign', 'lord_natal_nakshatra', 'lord_natal_dignity_d1',
  'lord_natal_shadbala_total', 'verification_pass_status', 'citation_ref',
] as const

// One compact Mahadasha as of a date has a 1 KiB primary budget. Preserve
// identity, provenance, citation, span and both re-derived conditions. Placement,
// sandhi and the full receipt diagnostics remain available with fields=all.
const MAHA_CARD_FIELDS = [
  'dasha_row_id', 'ayanamsha_id', 'system_id', 'level_n', 'lord_graha', 'lord_sign',
  'start_date', 'end_date', 'lord_natal_dignity_d1', 'lord_natal_shadbala_total',
  'verification_pass_status', 'citation_ref',
] as const

const DEFAULT_PAGE_LIMIT = 200
const MAX_PAGE_LIMIT = 1000
const MAX_PAGE_OFFSET = 1_000_000
const GA_DASHAS_ASSET_ID = 'ga_dashas'
const GA_DASHAS_OUTPUT_DIGEST_SPEC_SHA256 = '573e8aa1a0298d6626784b5ff540c004fd4d2298b6b47d2980a447acdc193d14'
const PAGE_CURSOR_DOMAIN = 'madhav:get_dashas:page_cursor:v1'

interface DashaPageCursor {
  readonly version: 1
  readonly build_id: string
  readonly offset: number
  readonly filter_fingerprint: string
}

function normalizePageLimit(value: unknown): number | null {
  if (value === undefined || value === null) return DEFAULT_PAGE_LIMIT
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  if (!Number.isFinite(numeric)) return null
  const integer = Math.floor(numeric)
  if (!Number.isSafeInteger(integer) || integer < 1) return null
  return Math.min(integer, MAX_PAGE_LIMIT)
}

function normalizePageOffset(value: unknown): number | null {
  if (value === undefined || value === null) return 0
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  if (!Number.isFinite(numeric)) return null
  const integer = Math.floor(numeric)
  if (!Number.isSafeInteger(integer) || integer < 0 || integer > MAX_PAGE_OFFSET) return null
  return integer
}

function filterFingerprint(filters: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(filters)).digest('hex')
}

function cursorMessage(kid: string, payload: string): string {
  return `${PAGE_CURSOR_DOMAIN}:${kid}.${payload}`
}

function encodePageCursor(cursor: DashaPageCursor, ring: InquiryLifecycleSigningKeyRing): string {
  const kid = ring.current.kid
  const payload = Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')
  const signature = createHmac('sha256', ring.current.material)
    .update(cursorMessage(kid, payload)).digest('base64url')
  return `${kid}.${payload}.${signature}`
}

function decodePageCursor(value: unknown, ring: InquiryLifecycleSigningKeyRing): DashaPageCursor | null {
  if (typeof value !== 'string' || value.length === 0) return null
  try {
    const parts = value.split('.')
    if (parts.length !== 3) return null
    const [kid, payload, providedSignature] = parts
    if (!kid || !payload || !providedSignature || !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(providedSignature)) return null
    const signingKey = [ring.current, ...(ring.previous ?? [])].find((candidate) => candidate.kid === kid)
    if (!signingKey) return null
    const payloadBytes = Buffer.from(payload, 'base64url')
    if (payloadBytes.toString('base64url') !== payload) return null
    const expectedSignature = createHmac('sha256', signingKey.material)
      .update(cursorMessage(kid, payload)).digest()
    const actualSignature = Buffer.from(providedSignature, 'base64url')
    if (actualSignature.toString('base64url') !== providedSignature
      || actualSignature.length !== expectedSignature.length
      || !timingSafeEqual(actualSignature, expectedSignature)) return null
    const parsed = JSON.parse(payloadBytes.toString('utf8')) as Partial<DashaPageCursor>
    if (parsed.version !== 1 || typeof parsed.build_id !== 'string' || parsed.build_id.length === 0
      || typeof parsed.filter_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.filter_fingerprint)
      || typeof parsed.offset !== 'number' || !Number.isInteger(parsed.offset)
      || parsed.offset < 0 || parsed.offset > MAX_PAGE_OFFSET) return null
    return parsed as DashaPageCursor
  } catch {
    return null
  }
}

function paginationError(chartId: string, code: string, error: string, extra: Record<string, unknown> = {}) {
  return {
    content: {
      chart_id: chartId,
      code,
      error,
      restart_required: true,
      rows: [],
      total: 0,
      more_available: false,
      next_offset: null,
      next_page_cursor: null,
      ...extra,
    },
    is_error: true,
  }
}

function projectRow(row: Record<string, unknown>, fields: readonly string[] | null): Record<string, unknown> {
  if (!fields) return row
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    if (f in row) out[f] = row[f]
  }
  return out
}

// F-120: level names for narration chain
const LEVEL_NAMES: Record<number, string> = {
  1: 'Mahadasha',
  2: 'Antardasha',
  3: 'Pratyantardasha',
  4: 'Sukshmadasha',
  5: 'Prana',
  6: 'Anu',
}

/**
 * Build the dasha-period narration string from a pre-populated byLevel map.
 * Exported for unit testing (no DB access required).
 * F-120: extends to finest running level, labels only that level "current",
 * and checks sandhi_flag at every level in the chain.
 */
export function buildDashaNarration(
  byLevel: Record<number, Record<string, unknown>>,
  birthDate: string | null
): string {
  const ageAtDate = (isoDate: string | null): string => {
    if (!birthDate || !isoDate) return 'age unknown'
    const b = new Date(birthDate)
    const d = new Date(isoDate)
    let years = d.getFullYear() - b.getFullYear()
    const hasHadBirthdayThisYear =
      d.getMonth() > b.getMonth() ||
      (d.getMonth() === b.getMonth() && d.getDate() >= b.getDate())
    if (!hasHadBirthdayThisYear) years -= 1
    return `age ~${years}`
  }

  const levelNums = Object.keys(byLevel).map(Number).sort((a, b) => a - b)
  if (levelNums.length === 0) return ''

  const finestLevel = Math.max(...levelNums)
  const finestRow = byLevel[finestLevel]
  const finestName = LEVEL_NAMES[finestLevel] ?? `Level${finestLevel}`
  const finestEnd = finestRow['end_date'] as string

  // Opening sentence names the currently running period — placed FIRST so that
  // "current" never appears after a coarser-level name in the string (test constraint).
  const currentSentence =
    `${finestRow['lord_graha']} ${finestName} is currently running (ends ${finestEnd}, ${ageAtDate(finestEnd)}).`

  // Chain sentence: levels 1 through finestLevel in ascending order, no inline "current" label.
  const chainParts: string[] = []
  for (const lvl of levelNums) {
    const row = byLevel[lvl]
    const name = LEVEL_NAMES[lvl] ?? `Level${lvl}`
    const endDate = row['end_date'] as string
    chainParts.push(`${row['lord_graha']} ${name} (ends ${endDate}, ${ageAtDate(endDate)})`)
  }
  const chainSentence = `You are in ${chainParts.join(' -> ')}.`

  // Natal sentences for sub-levels (AD and finer)
  const natalSentences: string[] = []
  for (const lvl of levelNums) {
    if (lvl === 1) continue
    const row = byLevel[lvl]
    if (row['lord_natal_dignity_d1'] && row['lord_natal_house_d1']) {
      const name = LEVEL_NAMES[lvl] ?? `Level${lvl}`
      natalSentences.push(
        `${row['lord_graha']}, your ${name} lord, is ${row['lord_natal_dignity_d1']} ` +
        `in your ${row['lord_natal_house_d1']} house (${row['lord_natal_nakshatra'] ?? 'nakshatra n/a'}).`
      )
    }
  }

  // Sandhi sentences for every level whose flag is set (F-120: check all levels, not only MD)
  const sandhiSentences: string[] = []
  for (const lvl of levelNums) {
    const row = byLevel[lvl]
    if (row['sandhi_flag']) {
      const name = LEVEL_NAMES[lvl] ?? `Level${lvl}`
      const nextRow = byLevel[lvl + 1]
      const blendClause = nextRow
        ? ` — worth weighing against ${nextRow['lord_graha']}'s own placement above rather than reading as blanket alarm`
        : ''
      sandhiSentences.push(
        `Note: the ${name} is in its sandhi (junction) window — classically a transitional caution period where both lords' effects blend${blendClause}.`
      )
    }
  }

  return [currentSentence, chainSentence, ...natalSentences, ...sandhiSentences]
    .filter(Boolean)
    .join(' ')
}

export const getDashasCapability: CapabilityDescriptor = {
  uri: 'marsys://tool/L1/get_dashas',
  type: 'tool',
  layer: 'L1',
  name: 'get_dashas',
  semantic_capabilities: DASHA_SCUS,
  description:
    'Retrieve dasha period data for a chart from the chart_dashas table. ' +
    'Covers the 7 dasha systems L1 actually builds: Vimshottari, Yogini, Ashtottari, ' +
    'Chara Karaka (Jaimini), Kalachakra, Mudda (annual/varshaphal), and Naisargika. ' +
    'Returns period boundaries (start/end dates), lord graha, level (Maha=1/Antar=2/Pratyantar=3/' +
    'Sookshma=4/Prana=5), and the dasha system identifier. ' +
    'FACETED (R5 W1): system (default vimshottari — pass system="all" for every system), ' +
    'level (default cap = 3, i.e. Maha/Antar/Pratyantar only — pass level for one exact level, ' +
    'or all_levels=true for every level), and window (default now±5y when no date filter is ' +
    'given at all — pass window_start/window_end, or as_of_date/date_contains/date_from to override). ' +
    'Use as_of_date to retrieve the dasha running on a specific date (e.g. today). ' +
    'Spans all systems and levels as a large, paginated result set — ' +
    'never served unwindowed; a bare chart_id call returns the default-faceted slice, not the dump. ' +
    'F-93: like system/level/window, ayanamsha_id now DOES default server-side — omitting it ' +
    'returns exactly one row (the project canonical ayanamsha, lahiri_chitrapaksha), not one ' +
    'row per ayanamsha. Pass ayanamsha_id explicitly only to request a non-canonical ayanamsha. ' +
    'KP exception (one frame by doctrine): system="vimshottari_kp" (the Moon\'s KP sub-period / sub-lord chain, ' +
    'an 8th system id) is always read at krishnamurti and labelled "KP frame (Krishnamurti ayanamsha)", whatever ' +
    'ayanamsha_id is passed; under system="all" its rows come from krishnamurti and every other system\'s rows ' +
    'from the requested or primary ayanamsha.',
  input_schema: {
    chart_id:      { type: 'string', description: 'Chart UUID', required: true },
    ayanamsha_id:  {
      type: 'string',
      description:
        'Filter by a stored ayanamsha_id (krishnamurti | lahiri_chitrapaksha | raman | ' +
        'surya_siddhanta_classical | true_chitra). Unknown values are rejected. ' +
        'F-93: defaults server-side to lahiri_chitrapaksha (the project canonical ayanamsha) ' +
        'when omitted — a bare call returns exactly one row, not one row per ayanamsha. Pass ' +
        'this explicitly only to request a different, non-canonical ayanamsha. Exception: the KP ' +
        'dasha system (system=vimshottari_kp) is always read at krishnamurti ("KP frame (Krishnamurti ' +
        'ayanamsha)"), whatever is passed here.',
    },
    system: {
      type: 'string',
      description:
        'Dasha system facet. One of: vimshottari | vimshottari_kp (the KP sub-period chain; read in the KP ' +
        'frame, krishnamurti) | yogini | ashtottari | chara_karaka | kalachakra | ' +
        'mudda | naisargika (case-insensitive; "chara"/"jaimini" alias to chara_karaka, "kp" to vimshottari_kp). ' +
        'Pass "all" to disable the system filter (all systems). Default: vimshottari.',
    },
    dasha_system: {
      type: 'string',
      description: 'Deprecated alias for `system` (kept for back-compat). `system` wins if both are passed.',
    },
    system_id: {
      type: 'string',
      description:
        'Alias for `system` using the raw chart_dashas.system_id column name — the value an LLM ' +
        'consumer most naturally reaches for (F-0354). Accepts the same vocabulary/aliases as `system` ' +
        '(vimshottari | vimshottari_kp | yogini | ashtottari | chara_karaka | kalachakra | mudda | ' +
        'naisargika; "all" for every system). Precedence: system > dasha_system > system_id. ' +
        'Previously dropped silently, defaulting every request to vimshottari and leaving all ~437k ' +
        'non-vimshottari rows dark.',
    },
    level: {
      type: 'string',
      description:
        'Dasha level facet — exact level. Accepts a number (1=Maha, 2=Antar, 3=Pratyantar, 4=Sookshma, ' +
        '5=Prana) or the level name. When set, overrides the default level-cap (see all_levels).',
    },
    all_levels: {
      type: 'boolean',
      description: 'Disable the default level-cap (level<=3) and return every built level. Ignored if `level` is set.',
    },
    window_start: { type: 'string', description: 'ISO date (YYYY-MM-DD). Window facet: only periods overlapping [window_start, window_end].' },
    window_end:   { type: 'string', description: 'ISO date (YYYY-MM-DD). Window facet: only periods overlapping [window_start, window_end].' },
    date_contains: { type: 'string', description: 'ISO date (YYYY-MM-DD). Returns dashas active on this date.' },
    date_from:     { type: 'string', description: 'ISO date (YYYY-MM-DD). Filters to dashas whose end_date >= this date. Pass the birth date to exclude pre-birth rows.' },
    as_of_date:    { type: 'string', description: 'ISO date (YYYY-MM-DD). Alias for date_contains — returns dashas active on this date ("what dasha am I running as of X"). Takes effect the same as date_contains; if both are passed, date_contains wins. A date before the chart birth date is served with an explicit structured pre-birth warning.' },
    lord_graha:    { type: 'string', description: 'Filter by dasha lord. Accepts a graha code, alias or name (SU, Sun and sun are the same; MO, MA, Rahu, Ketu ...), a sign name for the rashi dasha systems (chara_karaka, kalachakra, narayana: e.g. Taurus), or a yogini deity name (e.g. Mangala); resolved to the stored form. An unrecognised value returns an invalid_lord_graha error listing the recognised values, never an empty page.' },
    include_cross_check: {
      type: 'boolean',
      description:
        'Lahiri-primary PR-3: when true, adds `ayanamsha_cross_check` for the current Vimshottari Mahadasha ' +
        'lord (as of as_of_date/date_contains, else today) under the other four ayanamshas, even if this page ' +
        'does not itself carry that Mahadasha. A LABELLED cross-check ("Cross-check, not the reading"; ' +
        'categorical equality of the lord only). Independently of this flag, a single-ayanamsha Vimshottari page ' +
        'that serves the current Mahadasha always carries the compact identity cross-check. Not applied under ' +
        'ayanamsha_id:"all" (the raw multi-row option).',
    },
    fields: {
      type: 'string',
      description:
        'Projection facet. "compact" (default) — fact-card fields only (lord, sign, span, natal condition, ' +
        'citation); "all" — every chart_dashas column (verification metadata, jsonb sandhi/concurrent-lord ' +
        'detail); or a comma-separated column list for a custom projection.',
    },
    offset: { type: 'number', default: 0 },
    limit:  { type: 'number', default: 200 },
    page_cursor: {
      type: 'string',
      description: 'Opaque, build-pinned continuation token from next_page_cursor. It rejects changed filters or a replaced chart build and requires a restart rather than replaying an unsafe offset.',
    },
  },
  required_inputs: ['chart_id'],
  scope: 'per_chart',
  archetype: 'flat_fact',
  traversal_level: 'L-SIGNAL',
  tool_role: 'leaf',
  emits_references: true,
  grounds_to: { l1_fact_ids: true },
  lel_capable: false,
  // PB-1/S-2: reader-facing working-band label — closed lexicon, never a bespoke string.
  register: { reader_label: 'Consulting the chart — Daśā structure' },
  llm_hints: {
    agentic: { cost_class: 'cheap', cacheable: true },
    bulk_context: { pre_fetch_priority: 85, always_include: false },
  },
  async handler(args, _ctx) {
    try {
      const chartId = args.chart_id as string
      const expectedBuildId = args.build_id ? String(args.build_id) : null
      const limit = normalizePageLimit(args.limit)
      const requestedOffset = normalizePageOffset(args.offset)
      if (limit === null || requestedOffset === null) {
        return paginationError(
          chartId,
          'invalid_pagination',
          `get_dashas requires limit in [1, ${MAX_PAGE_LIMIT}] after normalization and offset in [0, ${MAX_PAGE_OFFSET}].`,
        )
      }
      // A numeric offset has no build identity. Retain offset=0 for legacy first-page callers
      // and retain next_offset in the response envelope, but do not permit an unpinned offset
      // to become a continuation across a replacement rebuild.
      if ((args.page_cursor === undefined || args.page_cursor === null) && requestedOffset > 0) {
        return paginationError(
          chartId,
          'page_cursor_required',
          'A nonzero offset is not a safe dasha continuation; restart from the first page and use next_page_cursor.',
        )
      }

      // F-93 + PR-2 (N-339/N-342): omitted -> the primary reading (Lahiri); aliases/any case are
      // normalised; ayanamsha_id:"all" (or ayanamsha_scope:"all", which the bridge sets) is the
      // explicit pooled opt-out; an unknown id (or the INVARIANT sentinel, which is not a
      // chart ayanamsha) stays an `invalid_ayanamsha_id` error listing the stored ids.
      // SS N-362 (a) (BEGIN): the KP dasha system is read in the KP frame, the passed id is never validated.
      const kpDashaFrame = requestsKpDashaSystem(args) ? resolveKpFrameAyanamsha(args) : null
      // SS N-362 (a) (END)
      const kpMixed = !kpDashaFrame && requestsAllDashaSystems(args) // SS N-368 (2): KP system rows inside a multi-system page
      let aya: ReturnType<typeof resolveHandlerAyanamsha>
      try {
        aya = kpDashaFrame ? kpDashaFrame.aya : resolveHandlerAyanamsha(args)
        if (aya.id === INVARIANT_AYANAMSHA) throw new InvalidAyanamshaError(INVARIANT_AYANAMSHA)
      } catch (e) {
        if (!(e instanceof InvalidAyanamshaError)) throw e
        return {
          content: {
            chart_id: chartId,
            code: 'invalid_ayanamsha_id',
            error: 'get_dashas: ayanamsha_id is not one of the stored chart ayanamshas.',
            recognized_ayanamsha_ids: [...REAL_AYANAMSHAS],
          },
          is_error: true,
        }
      }
      // null when the caller explicitly asked for "all".
      const ayanamshaId = aya.id
      // Fetch one extra row to prove whether this page has a continuation.  `total` remains
      // the page count for backwards compatibility; it is deliberately not presented as a
      // whole-result count because no matching COUNT query is issued here.
      const params: unknown[] = [chartId, limit + 1, requestedOffset]
      let pageWhere = `d.chart_id = $1`

      pageWhere += kpMixed
        ? pushMixedKpSystemAyanamshaFilter(aya, params, { column: 'd.ayanamsha_id', systemColumn: 'd.system_id' }) // SS N-368 (2)
        : pushAyanamshaFilter(aya, params, { column: 'd.ayanamsha_id' })

      // ── system facet (default vimshottari; "all" or an unrecognized value disables the filter
      // rather than silently returning zero rows — an unrecognized system name is a caller error
      // we surface via judgment metadata, not a defect we hide behind an empty result set) ──
      // F-0354: `system_id` (the raw column name) is honored as an alias so a caller passing
      // the natural column name is not silently defaulted to vimshottari. Precedence:
      // system > dasha_system > system_id.
      const systemInput =
        (args.system as string | undefined) ??
        (args.dasha_system as string | undefined) ??
        (args.system_id as string | undefined)
      let systemApplied: string | null = null
      let systemRequestedButUnknown: string | null = null
      if (systemInput && systemInput.toLowerCase() !== 'all') {
        const normalized = normalizeSystem(systemInput)
        if (normalized) {
          pageWhere += ` AND d.system_id = $${params.length + 1}`
          params.push(normalized)
          systemApplied = normalized
        } else {
          systemRequestedButUnknown = systemInput
        }
      } else if (!systemInput) {
        // Default facet value (design §18/E-5: dasha_query defaults to vimshottari, never
        // unwindowed-all-systems-by-default).
        pageWhere += ` AND d.system_id = $${params.length + 1}`
        params.push('vimshottari')
        systemApplied = 'vimshottari'
      }
      // systemInput === 'all' → no filter, systemApplied stays null (explicit opt-out).

      // ── level facet (default cap = 3: Maha/Antar/Pratyantar; explicit level wins) ──
      let levelApplied: number | 'cap<=3' | 'all' = 'all'
      if (args.level !== undefined && args.level !== null && args.level !== '') {
        const levelN = normalizeLevel(args.level as string | number)
        if (levelN !== null) {
          pageWhere += ` AND d.level_n = $${params.length + 1}`
          params.push(levelN)
          levelApplied = levelN
        }
      } else if (!args.all_levels) {
        pageWhere += ` AND d.level_n <= 3`
        levelApplied = 'cap<=3'
      }

      let lordGrahaApplied: { requested: string; stored: string } | null = null
      if (args.lord_graha) {
        const lord = resolveLordGrahaFilter(String(args.lord_graha))
        if (!lord.ok) {
          return {
            content: {
              chart_id: chartId,
              code: 'invalid_lord_graha',
              error: `get_dashas: lord_graha "${String(args.lord_graha)}" is not a recognised graha code/name, sign name or yogini deity name.`,
              recognized_lord_graha: [...LORD_GRAHA_STORED_FORMS],
            },
            is_error: true,
          }
        }
        pageWhere += ` AND d.lord_graha = $${params.length + 1}`
        params.push(lord.stored)
        lordGrahaApplied = { requested: String(args.lord_graha), stored: lord.stored }
      }

      // ── as-of / containment (P1 W0a fix — UNCHANGED semantics, still wins over window) ──
      // as_of_date is an alias for date_contains ("what dasha am I running as of X") — it
      // MUST gate the same containment filter, not be silently dropped (P1, R5 W0a punch-list).
      // date_contains wins if both are somehow present.
      const containsDate = (args.date_contains as string | undefined) ?? (args.as_of_date as string | undefined)
      let windowApplied: { start: string; end: string } | null = null
      // F-0471/0485: every temporal filter that is actually applied must be echoed back — a
      // requested date/window must NEVER be silently dropped. `window` (below) only reflected
      // window_start/window_end + the default; the point-in-time (as_of/date_contains) and
      // date_from filters applied silently. `date_filter` echoes exactly what gated the query.
      const dateFilterApplied: {
        as_of_date?: string
        date_from?: string
        default_window_applied?: boolean
      } = {}
      if (containsDate) {
        dateFilterApplied.as_of_date = containsDate
      }
      if (containsDate) {
        pageWhere += ` AND d.start_date <= $${params.length + 1}::date AND d.end_date >= $${params.length + 2}::date`
        params.push(containsDate)
        params.push(containsDate)
      }
      if (args.date_from) {
        // Exclude dashas that ended before date_from. The dasha running AT
        // date_from is included even if it started before (end_date >= date_from).
        pageWhere += ` AND d.end_date >= $${params.length + 1}::date`
        params.push(args.date_from as string)
        dateFilterApplied.date_from = args.date_from as string
      }

      // ── window facet (explicit window_start/window_end; overlap semantics) ──
      const windowStart = args.window_start as string | undefined
      const windowEnd = args.window_end as string | undefined
      if (windowStart) {
        pageWhere += ` AND d.end_date >= $${params.length + 1}::date`
        params.push(windowStart)
      }
      if (windowEnd) {
        pageWhere += ` AND d.start_date <= $${params.length + 1}::date`
        params.push(windowEnd)
      }
      if (windowStart || windowEnd) {
        windowApplied = { start: windowStart ?? '(open)', end: windowEnd ?? '(open)' }
      }

      // Design §18/E-5 default: if NO temporal facet at all was supplied (no as_of/date_contains,
      // no date_from, no window_start/window_end), the instrument must not serve unwindowed —
      // apply the documented default of now±5y so a bare chart_id+system call never dumps the
      // full multi-decade/multi-level timeline.
      const anyTemporalFacetGiven = Boolean(containsDate || args.date_from || windowStart || windowEnd)
      if (!anyTemporalFacetGiven) {
        const today = new Date()
        const start = new Date(today)
        start.setFullYear(start.getFullYear() - 5)
        const end = new Date(today)
        end.setFullYear(end.getFullYear() + 5)
        const startIso = start.toISOString().slice(0, 10)
        const endIso = end.toISOString().slice(0, 10)
        pageWhere += ` AND d.end_date >= $${params.length + 1}::date AND d.start_date <= $${params.length + 2}::date`
        params.push(startIso)
        params.push(endIso)
        windowApplied = { start: startIso, end: endIso }
        dateFilterApplied.default_window_applied = true
      }

      // A continuation is meaningful only for this exact normalized query and a freshly
      // proven ga_dashas receipt. `dasha_row_id` is regenerated on rebuild, so a bare
      // offset cannot safely cross the receipt-selected build boundary.
      const queryFilterFingerprint = filterFingerprint({
        chart_id: chartId,
        ayanamsha_id: ayanamshaId ?? 'all',
        system_id: systemApplied,
        ...(kpMixed ? { kp_frame: `${KP_FRAME_DASHA_SYSTEM}@${KP_FRAME_AYANAMSHA}` } : {}), // SS N-368 (2): the cursor covers the KP frame
        level: levelApplied,
        lord_graha: lordGrahaApplied?.stored ?? null,
        date_contains: containsDate ?? null,
        date_from: args.date_from ?? null,
        window_start: windowApplied?.start ?? null,
        window_end: windowApplied?.end ?? null,
        order: 'system_id:asc,ayanamsha_serve_order:asc,start_date:asc,level_n:asc,start_iso:asc,dasha_row_id:asc',
      })
      let signingRing: InquiryLifecycleSigningKeyRing
      try {
        signingRing = loadInquiryLifecycleSigningKeyRing()
      } catch {
        return paginationError(chartId, 'page_cursor_signing_unavailable', 'Dasha continuation signing is unavailable; this response cannot safely establish a pagination snapshot.')
      }
      let offset = requestedOffset
      let cursor: DashaPageCursor | null = null
      if (args.page_cursor !== undefined && args.page_cursor !== null) {
        cursor = decodePageCursor(args.page_cursor, signingRing)
        if (!cursor) {
          return paginationError(chartId, 'invalid_page_cursor', 'The supplied page_cursor is malformed, unsigned, or outside the supported pagination range.')
        }
        if (cursor.filter_fingerprint !== queryFilterFingerprint) {
          return paginationError(chartId, 'page_cursor_filter_mismatch', 'The supplied page_cursor was minted for different normalized query filters; restart from the first page.')
        }
        offset = cursor.offset
      }
      params[2] = offset
      params.push(GA_DASHAS_ASSET_ID, GA_DASHAS_OUTPUT_DIGEST_SPEC_SHA256)
      const assetIdParam = params.length - 1
      const specParam = params.length

      // This single statement gives the replacement fence, receipt/freshness proof, and page
      // the same PostgreSQL statement snapshot. A completed build alone is not proof: only a
      // chart-scoped ga_dashas receipt with this reviewed digest spec and matching fresh state
      // may select the build. The fence covers an active replacement AND a terminal ga_dashas
      // run whose mutation/terminal time is at-or-after the selected receipt but lacks its own
      // fresh/proven receipt. A run can start before a later successful run and still mutate
      // afterwards, so started_at is not a safe ordering boundary. The asset's ended_at is
      // the producer-specific mutation boundary; fall back to the run's terminal time only
      // when it is absent. NULL for both fences conservatively; a terminal asset known to
      // have ended before the receipt does not block it.
      let pageResult: { rows: Array<{
        replacement_in_progress: boolean
        eligible_build_id: string | null
        rows: Record<string, unknown>[]
      }> }
      try {
        pageResult = await query<{
          replacement_in_progress: boolean
          eligible_build_id: string | null
          rows: Record<string, unknown>[]
        }>(
          `WITH eligible_receipt AS (
           -- build_id is the run that WROTE the served rows (shared served-generation rule):
           -- a skip_no_delta run re-attributes the receipt but never rewrites the rows.
           SELECT ${servedRowsBuildIdSql({ receipt: 'receipt', receiptRun: 'receipt_run', receiptAsset: 'receipt_asset' })}::text AS build_id,
                  receipt.observed_at AS observed_at
             FROM asset_provenance_receipts receipt
             JOIN asset_freshness freshness
               ON freshness.asset_id = receipt.asset_id
              AND freshness.scope_key = receipt.scope_key
              AND freshness.partition_key = receipt.partition_key
              AND freshness.receipt_version = receipt.receipt_version
             JOIN build_runs receipt_run ON receipt_run.id = receipt.build_id
             LEFT JOIN build_run_assets receipt_asset
               ON receipt_asset.run_id = receipt.build_id AND receipt_asset.asset_id = receipt.asset_id
            WHERE receipt.asset_id = $${assetIdParam}::text
              AND receipt.chart_id = $1::uuid
              AND receipt.receipt_state = 'proven'
              AND receipt.output_digest_spec_sha256 = $${specParam}::text
              AND freshness.freshness_state = 'fresh'
              AND receipt_run.chart_id = $1::uuid
              AND ${servedReceiptRunAdmitsSql({ receipt: 'receipt', receiptRun: 'receipt_run', receiptAsset: 'receipt_asset' })}
            ORDER BY receipt.observed_at DESC
            LIMIT 1
         ), replacement_fence AS (
           SELECT EXISTS (
             SELECT 1
               FROM build_run_assets fenced_asset
               JOIN build_runs fenced_run ON fenced_run.id = fenced_asset.run_id
              WHERE fenced_run.chart_id = $1::uuid
                AND fenced_asset.asset_id = $${assetIdParam}::text
                AND (
                  fenced_run.state IN ('planned', 'running', 'paused')
                  OR (
                    -- A queued row that a terminal run never dispatched cannot have
                    -- mutated served rows; it is orphan hygiene, not replacement work.
                    NOT (fenced_asset.state = 'queued' AND fenced_asset.started_at IS NULL)
                    AND EXISTS (
                      SELECT 1 FROM eligible_receipt eligible
                       WHERE COALESCE(fenced_asset.ended_at, fenced_run.ended_at) IS NULL
                          OR COALESCE(fenced_asset.ended_at, fenced_run.ended_at) >= eligible.observed_at
                    )
                    AND NOT EXISTS (
                      SELECT 1
                        FROM asset_provenance_receipts proven_receipt
                        JOIN asset_freshness proven_freshness
                          ON proven_freshness.asset_id = proven_receipt.asset_id
                         AND proven_freshness.scope_key = proven_receipt.scope_key
                         AND proven_freshness.partition_key = proven_receipt.partition_key
                         AND proven_freshness.receipt_version = proven_receipt.receipt_version
                       WHERE proven_receipt.asset_id = fenced_asset.asset_id
                         AND proven_receipt.chart_id = $1::uuid
                         AND proven_receipt.build_id = fenced_run.id
                         AND proven_receipt.receipt_state = 'proven'
                         AND proven_receipt.output_digest_spec_sha256 = $${specParam}::text
                         AND proven_freshness.freshness_state = 'fresh'
                    )
                  )
                )
           ) AS replacement_in_progress
         ), page_rows AS (
           SELECT to_jsonb(d) AS row,
                  d.system_id AS order_system_id,
                  d.ayanamsha_id AS order_ayanamsha_id,
                  d.start_date AS order_start_date,
                  d.level_n AS order_level_n,
                  d.start_iso AS order_start_iso,
                  d.dasha_row_id::text AS order_dasha_row_id
             FROM chart_dashas d
             JOIN eligible_receipt eligible ON d.build_id = eligible.build_id::uuid
            WHERE ${pageWhere}
            ORDER BY d.system_id ASC, ${ayanamshaServeOrderBy('d.ayanamsha_id')} ASC, d.start_date ASC, d.level_n ASC, d.start_iso ASC, d.dasha_row_id ASC
            LIMIT $2 OFFSET $3
         )
         SELECT fence.replacement_in_progress,
                eligible.build_id AS eligible_build_id,
                COALESCE(
                  jsonb_agg(page_rows.row ORDER BY page_rows.order_system_id ASC, ${ayanamshaServeOrderBy('page_rows.order_ayanamsha_id')} ASC,
                    page_rows.order_start_date ASC, page_rows.order_level_n ASC, page_rows.order_start_iso ASC,
                    page_rows.order_dasha_row_id ASC) FILTER (WHERE page_rows.row IS NOT NULL),
                  '[]'::jsonb
                ) AS rows
           FROM replacement_fence fence
           LEFT JOIN eligible_receipt eligible ON true
           LEFT JOIN page_rows ON true
          GROUP BY fence.replacement_in_progress, eligible.build_id`,
          params,
        )
      } catch {
        return paginationError(chartId, 'ga_dashas_snapshot_unavailable', 'The ga_dashas receipt and page snapshot could not be read consistently; restart after provenance is available.')
      }
      const pageSnapshot = pageResult.rows[0]
      if (!pageSnapshot) {
        return paginationError(chartId, 'ga_dashas_receipt_unavailable', 'No consistent ga_dashas receipt snapshot was available; restart after provenance is complete.')
      }
      if (pageSnapshot.replacement_in_progress) {
        return paginationError(chartId, 'ga_dashas_replacement_in_progress', 'A ga_dashas replacement is in progress; restart after the asset and its fresh provenance receipt are complete.')
      }
      const activeBuildId = pageSnapshot.eligible_build_id
      if (!activeBuildId) {
        return paginationError(chartId, 'ga_dashas_receipt_unavailable', 'No fresh, proven ga_dashas receipt with the reviewed digest specification is available for this chart.')
      }
      if (expectedBuildId && activeBuildId !== expectedBuildId) {
        return paginationError(
          chartId,
          'ga_dashas_build_mismatch',
          'The fresh proven ga_dashas receipt belongs to a different build than the caller-selected chart generation; no dasha rows were served.',
          { expected_build_id: expectedBuildId, active_build_id: activeBuildId },
        )
      }
      if (cursor && cursor.build_id !== activeBuildId) {
        return paginationError(chartId, 'page_cursor_build_changed', 'The fresh proven ga_dashas receipt build changed after this page_cursor was minted; restart from the first page.', {
          cursor_build_id: cursor.build_id,
          active_build_id: activeBuildId,
        })
      }
      const fetchedRows = Array.isArray(pageSnapshot.rows) ? pageSnapshot.rows : []
      const moreAvailable = fetchedRows.length > limit
      const rows = fetchedRows.slice(0, limit)

      // ── R-43 (WP-1.8): dasha-lord natal strength re-derivation, SERVE-side ──────────
      // The denormalized chart_dashas.lord_natal_dignity_d1 / lord_natal_shadbala_total
      // columns are wrong or NULL for every row (native chart: 100% NULL on both) — so
      // dasha-lord strength was invisible to judgment. Per the register's own prescription
      // and §N.5 (L1 chart_facts is the authority over any L2+ denormalization), we RE-DERIVE
      // both at serve time from chart_facts and NEVER trust the stale column. A pre-existing
      // enrichment attempt keyed shadbala on 2-letter codes (SU/VE…), but chart_dashas.lord_graha
      // stores the DISPLAY name ("Venus") — so it silently matched nothing (a second R-43 bug).
      // This block keys on display-name → chart_facts subject-code, per (ayanamsha, graha),
      // and carries a PERMANENT verifier cross-check (served == chart_facts). Re-derived
      // condition keyed by `${ayanamsha_id}|${factSubject}` (factSubjectForLord, F-A11,
      // handles both classical graha names and yogini deity names).
      const dignityMap: Record<string, string | null> = {}
      const shadbalMap: Record<string, number | null> = {}
      // R3 boundary ("explicit-empty build-fence semantics"): distinguish "re-derivation ran
      // (found something or genuinely found nothing)" from "re-derivation could not even
      // start because no served generation resolved" — the latter must NOT be reported with
      // the same 're-derived@serve' source label as a successful pass, since every row would
      // otherwise look identically "checked and null" regardless of which happened.
      let natalConditionSource = 'chart_facts:re-derived@serve (WP-1.8/R-43)'
      let natalConditionCause: ServedGenerationCauseSummary | null = null
      try {
        // Distinct (ayanamsha, factSubject) pairs actually present in the served rows.
        const pairs = new Map<string, { aya: string; subj: string }>()
        for (const r of rows) {
          const aya = r['ayanamsha_id'] as string | undefined
          const subj = factSubjectForLord(r['lord_graha'] as string | undefined)
          if (aya && subj) pairs.set(`${aya}|${subj}`, { aya, subj })
        }
        if (pairs.size > 0) {
          const ayas = [...new Set([...pairs.values()].map(p => p.aya))]
          const subs = [...new Set([...pairs.values()].map(p => p.subj))]
          // Dignity and shadbala facts are written by ga_vargas/ga_strength, not ga_dashas, so
          // they are fenced by the chart's served build set — never by the dasha rows' run.
          const generation = await resolveChartServedGeneration(chartId, null)
          const servedBuildIds = generation.served_build_ids
          if (servedBuildIds.length === 0) {
            // Explicit-empty fence, not absence of dignity/shadbala data: binding
            // `build_id = ANY($5::uuid[])` to `[]` would match zero rows and look exactly
            // like "genuinely no dignity/shadbala facts" — refuse to run that query at all,
            // and disclose the real reason via natal_condition_source instead.
            natalConditionSource = 'unavailable:no_served_generation'
            if (generation.assets !== undefined || generation.withheld_builds !== undefined) {
              natalConditionCause = summarizeServedGenerationCause(generation)
            }
          } else {
            const condRes = await query<{ ayanamsha_id: string; fact_subject: string; dignity_state: string | null; shadbala_rupa: number | null }>(
              `SELECT ayanamsha_id, fact_subject,
                      MAX(fact_value_text) FILTER (WHERE fact_category = 'graha_dignity_per_varga') AS dignity_state,
                      MAX(fact_value_num)  FILTER (WHERE fact_category = 'graha_shadbala_total')     AS shadbala_rupa
               FROM chart_facts
               WHERE chart_id = $1 AND ayanamsha_id = ANY($2::text[])
                 AND build_id = ANY($5::uuid[])
                 AND (
                   (fact_category = 'graha_dignity_per_varga' AND fact_key = 'dignity_state' AND fact_subject = ANY($4::text[]))
                   OR (fact_category = 'graha_shadbala_total' AND fact_key = 'rupa' AND fact_subject = ANY($3::text[]))
                 )
               GROUP BY ayanamsha_id, fact_subject`,
              [chartId, ayas, subs, subs.map(s => `D1_${s}`), [...servedBuildIds]],
            )
            // The dignity subject is `D1_<code>`; shadbala subject is `<code>`. Split by the two shapes.
            for (const cr of condRes.rows) {
              if (cr.dignity_state !== null && cr.fact_subject.startsWith('D1_')) {
                dignityMap[`${cr.ayanamsha_id}|${cr.fact_subject.slice(3)}`] = cr.dignity_state
              }
              if (cr.shadbala_rupa !== null && !cr.fact_subject.startsWith('D1_')) {
                shadbalMap[`${cr.ayanamsha_id}|${cr.fact_subject}`] = Number(cr.shadbala_rupa)
              }
            }
          }
        }
      } catch {
        // Non-blocking: strength re-derivation is best-effort; absence serves null (never the
        // stale column) — but disclosed as unavailable, not silently claimed re-derived.
        natalConditionSource = 'unavailable:resolution_failed'
      }

      // PERMANENT verifier cross-check (register-mandated): the served dignity/shadbala are drawn
      // ONLY from chart_facts, so served == chart_facts holds BY CONSTRUCTION (§N.5 — L1 authority).
      // The always-on wire disclosure is a single compact provenance marker (envelope-budget safe,
      // WP-1.5 ≤1KB gate); the exhaustive per-row served==chart_facts cross-check — the register's
      // own prescription — is CI-enforced in wp18_cross_path_fidelity.integration.test.ts, which
      // independently re-reads chart_facts and asserts equality on every dasha row of both charts.
      const enrichedRows = rows.map(row => {
        const aya = row['ayanamsha_id'] as string | undefined
        const subj = factSubjectForLord(row['lord_graha'] as string | undefined)
        const key = aya && subj ? `${aya}|${subj}` : null
        const rederivedDignity = key ? (dignityMap[key] ?? null) : null
        const rederivedShadbala = key ? (shadbalMap[key] ?? null) : null
        return {
          ...row,
          // Authoritative re-derived values override the (NULL/wrong) denormalized columns.
          lord_natal_dignity_d1: rederivedDignity,
          lord_natal_shadbala_total: rederivedShadbala,
          natal_condition_source: natalConditionSource,
        }
      })

      // ── fields projection (default: compact fact-card shape) ──
      const fieldsInput = (args.fields as string | undefined)?.trim()
      let fieldsApplied: string
      let projectFields: readonly string[] | null
      const compact = !fieldsInput || fieldsInput.toLowerCase() === 'compact'
      const mahaCard = compact && systemApplied === 'vimshottari' && levelApplied === 1
        && !!containsDate && aya.id !== null && !moreAvailable && rows.length === 1
      if (compact) {
        projectFields = mahaCard ? MAHA_CARD_FIELDS : COMPACT_FIELDS
        fieldsApplied = 'compact'
      } else if (fieldsInput.toLowerCase() === 'all') {
        projectFields = null
        fieldsApplied = 'all'
      } else {
        projectFields = fieldsInput.split(',').map(f => f.trim()).filter(Boolean)
        fieldsApplied = projectFields.join(',')
      }
      // SS N-368: each vimshottari_kp row carries its frame (single-system KP page and multi-system page alike).
      const projectedRows = enrichedRows.map(row => {
        const projected = projectRow(row, projectFields)
        return (kpDashaFrame || kpMixed) && isKpDashaRow(row) ? { ...projected, frame_label: KP_FRAME_LABEL } : projected
      })

      const judgment_flags: JudgmentFlagEntry[] = []
      if (natalConditionCause && (natalConditionCause.unresolved_assets.length > 0 || natalConditionCause.withheld_builds.length > 0)) {
        const assetList = natalConditionCause.unresolved_assets.slice(0, 6).map(a => `${a.asset_id} (${a.reason})`).join(', ')
        judgment_flags.push(judgmentFlag(
          'served_generation_unresolved_assets',
          `natal condition unavailable (no_served_generation)` +
            (assetList ? `; unresolved assets: ${assetList}` : '') +
            (natalConditionCause.withheld_builds.length ? `; withheld builds: ${natalConditionCause.withheld_builds.length}` : ''),
          'warning',
        ))
      }
      if (lordGrahaApplied && lordGrahaApplied.requested !== lordGrahaApplied.stored) {
        judgment_flags.push(judgmentFlag(
          'lord_graha_resolved',
          `lord_graha "${lordGrahaApplied.requested}" was resolved to the stored form "${lordGrahaApplied.stored}".`
        ))
      }
      if (systemRequestedButUnknown) {
        judgment_flags.push(judgmentFlag(
          'system_facet_unrecognized',
          `"${systemRequestedButUnknown}" is not one of ${KNOWN_SYSTEMS.join('|')} — filter NOT applied, all systems served.`
        ))
      }

      // F-33: a pre-birth as-of date can legitimately select a computed dasha period, but it
      // is not a meaningful "current dasha" question for this chart. Keep the factual rows,
      // and make that boundary machine-readable rather than leaving a negative age buried in
      // optional narration. The birth-date lookup is metadata-only and must not break serving.
      let chartBirthDate: string | null = null
      let temporalContext: Record<string, unknown> | null = null
      if (containsDate) {
        try {
          const birthRows = await query<{ birth_date: string; as_of_date_precedes_birth: boolean }>(
            `SELECT birth_date::text AS birth_date,
                    ($2::date < birth_date) AS as_of_date_precedes_birth
             FROM charts WHERE id = $1`,
            [chartId, containsDate]
          )
          chartBirthDate = birthRows.rows[0]?.birth_date ?? null
          if (chartBirthDate && birthRows.rows[0]?.as_of_date_precedes_birth) {
            temporalContext = {
              as_of_date: containsDate,
              birth_date: chartBirthDate,
              as_of_date_status: 'pre_birth',
            }
            judgment_flags.push(judgmentFlag(
              'as_of_date_precedes_chart_birth',
              `as_of_date ${containsDate} precedes this chart's birth date ${chartBirthDate}; returned dasha rows are historical computation, not a native life-period reading.`,
              'warning',
            ))
          }
        } catch {
          // Non-blocking metadata: absence must not turn an otherwise valid fact lookup into an error.
          chartBirthDate = null
        }
      }

      // ── R5.3 B2 (Pratinidhi-R Q6-N-2 ruling): current-dasha narration ──
      // This tool is a flat_fact/leaf archetype that has never carried a narration field.
      // Built ONLY from rows already fetched in this call (no new computation, no new
      // fact_ids) + the chart's birth_date (project-level FORENSIC constant, threaded from
      // the `charts` table the same way get_graha_yuddha.ts already does — display-string
      // date→age arithmetic, not astrological computation). Fires only for the as_of_date/
      // date_contains "current dasha" shape, on the canonical (non-kp_sub) vimshottari rows,
      // to avoid narrating two self-contradicting end dates from the kp_sub/L-tagged variant
      // pairs chart_dashas serves side by side at Antar/Pratyantar level.
      let narration: string | null = null
      const drill_pointers: DrillPointer[] = []
      if (containsDate && systemApplied === 'vimshottari') {
        try {
          const isCanonicalRow = (r: Record<string, unknown>) =>
            !String(r['citation_ref'] ?? '').includes('kp_sub')

          // INVARIANT(F-120): no upper bound on lvl — collect all levels the caller supplies.
          // If you add `lvl > N` here, the narration_F120 test suite will fail.
          const byLevel: Record<number, Record<string, unknown>> = {}
          for (const rawRow of enrichedRows) {
            const row = rawRow as Record<string, unknown>
            const lvl = row['level_n'] as number
            if (lvl < 1) continue
            // Prefer the canonical (non-kp_sub) row per level; first-seen otherwise.
            if (byLevel[lvl] === undefined || isCanonicalRow(row)) {
              byLevel[lvl] = row
            }
          }

          if (byLevel[1] && byLevel[2] && byLevel[3]) {
            narration = buildDashaNarration(byLevel, chartBirthDate)

            const finest = Math.max(...Object.keys(byLevel).map(Number))
            const finestRow = byLevel[finest]
            const finestEnd = finestRow['end_date'] as string
            const finestName = LEVEL_NAMES[finest] ?? `Level${finest}`
            drill_pointers.push({
              instrument: 'ganita_dashas_get',
              hint: `The period after the current ${finestName} (ends ${finestEnd}) is not returned by ` +
                `an as_of_date call — re-call with as_of_date just after ${finestEnd} (or window_start=${finestEnd}) ` +
                `to see the next lord and its natal condition.`,
              pointer_type: 'dasha_of_promise',
            })
          }
        } catch {
          // Non-blocking: narration is additive; a failure here must not break the base response.
          narration = null
        }
      }

      // MC-021/024 (ŚODHANA T4): the envelope never told a caller how DEEP this chart's dasha
      // data actually goes — level<=3 was the silent default cap, and nothing disclosed that
      // level 4 (Sūkṣma) exists and is requestable (`level=4` or `all_levels=true`), or that
      // level 5 (Prāṇa) is NOT built. Computed independently of whatever level/all_levels facet
      // THIS call applied (scoped only to chart_id + the same system/ayanamsha filter, so it
      // answers "how deep does this chart go", not "how deep did this particular page go").
      let levelsAvailable: number | null = null
      try {
        const lvlParams: unknown[] = [chartId]
        let lvlSql = `SELECT MAX(level_n)::int AS max_level FROM chart_dashas WHERE chart_id = $1`
        lvlSql += kpMixed ? pushMixedKpSystemAyanamshaFilter(aya, lvlParams) : pushAyanamshaFilter(aya, lvlParams)
        lvlSql += ` AND build_id = $${lvlParams.length + 1}::uuid`
        lvlParams.push(activeBuildId)
        if (systemApplied) {
          lvlSql += ` AND system_id = $${lvlParams.length + 1}`
          lvlParams.push(systemApplied)
        }
        const lvlResult = await query<{ max_level: number | null }>(lvlSql, lvlParams)
        levelsAvailable = lvlResult.rows[0]?.max_level ?? null
      } catch {
        // Non-blocking meta field — a failure here must not break the base response.
        levelsAvailable = null
      }

      // Lahiri-primary PR-3 (SS N-342): the labelled cross-check of the CURRENT MAHADASHA LORD, an identity
      // fact. The primary rows above are final and never merged with it. Always-on and compact when this
      // page serves the current Vimshottari Mahadasha; opt-in (include_cross_check) when it does not.
      // Not applied under the raw "all" option. The other ayanamshas' Mahadasha is read from the SAME
      // proven build (`activeBuildId`) as the page.
      let crossCheck: Awaited<ReturnType<typeof fetchIdentityCrossCheck>> | undefined
      if (aya.id !== null && (REAL_AYANAMSHAS as readonly string[]).includes(aya.id) && systemApplied === 'vimshottari') {
        const asOf = containsDate ?? new Date().toISOString().slice(0, 10)
        const day = (v: unknown): string => String(v ?? '').slice(0, 10)
        const pageServesCurrentMaha = rows.some(r =>
          r['level_n'] === 1 && day(r['start_date']) <= asOf && asOf <= day(r['end_date']) && day(r['start_date']) !== '')
        if (pageServesCurrentMaha || args.include_cross_check === true) {
          crossCheck = await fetchIdentityCrossCheck(chartId, aya.id, {
            facts: ['maha_lord'], asOfDate: asOf, dashaBuildId: activeBuildId,
            // SS N-361: always-on = COMPACT (summary only); the per-ayanamsha detail only on include_cross_check:true.
            mode: args.include_cross_check === true ? 'full' : 'compact',
            scope: pageServesCurrentMaha && args.include_cross_check !== true ? 'identity_facts' : 'requested_facts',
          })
        }
      }

      return {
        content: {
          chart_id: chartId,
          ...ayanamshaScopeEcho(aya),
          ...(crossCheck ? { [CROSS_CHECK_KEY]: crossCheck } : {}),
          ...(kpDashaFrame ? kpDashaFrame.echo : {}), // SS N-362 (a): frame_label (+ ayanamsha_note when another frame was asked for)
          ...(kpMixed ? mixedKpSystemEcho(args, enrichedRows.some(isKpDashaRow)) : {}), // SS N-368 (2): kp_frame (+ note for an explicit id)
          source_table: 'chart_dashas',
          build_id: activeBuildId,
          levels_available: levelsAvailable,
          facets_applied: {
            system: systemApplied ?? 'all',
            level: levelApplied,
            window: windowApplied,
            // F-0471/0485: echo the point-in-time / date_from filters that `window` alone omitted,
            // so a requested date/window is provably reflected back and never silently dropped.
            date_filter: dateFilterApplied,
            // The caller's lord_graha as asked and as resolved to the stored form (never applied verbatim, never silently dropped).
            ...(lordGrahaApplied ? { lord_graha: lordGrahaApplied } : {}),
            fields: fieldsApplied,
            ayanamsha: ayanamshaId ?? 'all',
          },
          rows: projectedRows,
          total: projectedRows.length,
          more_available: moreAvailable,
          // Legacy envelope compatibility only. A subsequent nonzero bare offset is rejected;
          // callers must use the build-pinned opaque cursor above.
          next_offset: moreAvailable ? offset + rows.length : null,
          next_page_cursor: moreAvailable ? encodePageCursor({
            version: 1,
            build_id: activeBuildId,
            offset: offset + rows.length,
            filter_fingerprint: queryFilterFingerprint,
          }, signingRing) : null,
          // R-43 (WP-1.8): dasha-lord natal dignity + shadbala are re-derived from chart_facts at
          // serve time (the denormalized chart_dashas columns are NULL/wrong; §N.5 — L1 is the
          // authority). Compact always-on provenance marker (envelope-budget safe); the exhaustive
          // served==chart_facts cross-check is CI-enforced (wp18_cross_path_fidelity.integration).
          // R3 boundary review follow-up: this envelope-level marker must reflect the SAME
          // natalConditionSource every row's own field reports (§N.7/§N.8 — a verification flag
          // needs a real detector behind it) — it must never assert a successful re-derivation
          // happened when the served generation could not be resolved.
          natal_condition_provenance: natalConditionSource,
          // On a single compact card, the source names the refusal and judgment_flags
          // discloses the affected assets. The detailed build list can exceed the entire budget.
          ...(natalConditionCause && !mahaCard ? { natal_condition_cause: natalConditionCause } : {}),
          ...(narration ? { narration } : {}),
          ...(drill_pointers.length > 0 ? { drill_pointers } : {}),
          ...(temporalContext ? { temporal_context: temporalContext } : {}),
        },
        is_error: false,
        ...(judgment_flags.length > 0 ? { judgment_flags } : {}),
      }
    } catch (err) {
      return { content: String(err), is_error: true }
    }
  },
}
