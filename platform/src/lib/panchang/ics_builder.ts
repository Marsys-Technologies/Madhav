/**
 * ics_builder.ts — iCal (RFC 5545) builders for Panchang events.
 *
 * Exports:
 *   buildDayIcs(panchang, location)   → ICS string for a full Panchang day
 *   buildMuhuratIcs(windows, location) → ICS string for Muhurat Finder results
 *
 * Phase: 4C-7 (Item 2)
 */

import ical, { ICalCalendarMethod } from 'ical-generator'
import type { PanchangDay } from '@/app/panchang/hooks/usePanchangDay'
import type { MuhuratWindow } from '@/app/panchang/hooks/useMuhuratFinder'

// ── Constants ─────────────────────────────────────────────────────────────────

const PROD_ID = '-//MARSYS-JIS//Panchang Calendar//EN'
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? 'https://amjis-web.run.app'

// Default event duration for auspicious yogas (90 minutes if no end time)
const DEFAULT_AUSPICIOUS_DURATION_MS = 90 * 60 * 1000

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Parse a UTC ISO string or null to a Date or null */
function parseUtc(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const d = new Date(iso)
  return isNaN(d.getTime()) ? null : d
}

/** Star rating unicode for SUMMARY lines */
function starsFor(score: number): string {
  const stars = Math.round(Math.max(1, Math.min(5, score)))
  return '★'.repeat(stars) + '☆'.repeat(5 - stars)
}

/** Format a breakdown dict as a readable text block for ICS DESCRIPTION */
function formatBreakdown(breakdown: Record<string, number>): string {
  const lines = Object.entries(breakdown)
    .filter(([, v]) => v !== 0)
    .sort(([, a], [, b]) => b - a)
    .map(([k, v]) => `  • ${k}: ${v >= 0 ? '+' : ''}${v.toFixed(2)}`)
  return lines.length > 0 ? lines.join('\n') : '  (no breakdown available)'
}

// ── buildDayIcs ───────────────────────────────────────────────────────────────

/**
 * Build an ICS string for all significant events in a Panchang day.
 *
 * Adds:
 *   - Auspicious yogas (if any) with category MARSYS-Panchang/auspicious
 *   - Inauspicious windows (Rahu/Yama/Gulika/Bhadra) with category MARSYS-Panchang/avoid
 *
 * @param panchang  PanchangDay object (from usePanchangDay / SSR fetch)
 * @param location  Human-readable location string (e.g. "Bhubaneswar, IN")
 */
export function buildDayIcs(panchang: PanchangDay, location: string): string {
  const cal = ical({
    prodId: PROD_ID,
    name: `Panchang — ${panchang.date}`,
    method: ICalCalendarMethod.PUBLISH,
    description: `MARSYS-JIS Panchang for ${location} on ${panchang.date}`,
  })

  appendPanchangDay(cal, panchang, location)
  return cal.toString()
}

/** Current sidecar lists and the older keyed fixtures share one export path. */
export function appendPanchangDay(cal: ReturnType<typeof ical>, day: PanchangDay, location: string) {
  const link = new URL('/panchang', APP_URL)
  link.searchParams.set('d', day.date)
  link.searchParams.set('loc', 'custom')
  link.searchParams.set('lat', String(day.lat))
  link.searchParams.set('lon', String(day.lon))
  const seen = new Set<string>()
  for (const [group, rows] of [
    ['avoid', day.timings.inauspicious],
    ['auspicious', day.timings.auspicious],
    ['auspicious', day.special_yogas],
  ] as const) {
    for (const [key, row] of Object.entries(rows ?? {})) {
      if (!row || typeof row !== 'object') continue
      const timing = row as Record<string, unknown>
      const label = timing.label ?? timing.yoga ?? timing.name ?? (Array.isArray(rows) ? null : key)
      const from = timing.start_utc ?? timing.start
      const to = timing.end_utc ?? timing.end
      if (typeof label !== 'string' || !label || typeof from !== 'string' || typeof to !== 'string') continue
      const start = parseUtc(from)
      const end = parseUtc(to)
      if (!start || !end || end <= start) continue
      const name = label.replaceAll('_', ' ').replace(/\b[a-z]/g, c => c.toUpperCase())
      const score = timing.stars ?? timing.score
      const stars = typeof score === 'number' && Number.isFinite(score) ? ' ' + starsFor(score) : ''
      const id = [day.lat, day.lon, group, label, start.toISOString()].map(encodeURIComponent).join('-')
      if (seen.has(id)) continue
      seen.add(id)
      cal.createEvent({
        id: id + '@panchang.madhav',
        start, end, location,
        summary: group === 'avoid' ? `⚠️ ${name} — Avoid` : `✨ ${name}${stars}`,
        description: `${name} — ${day.date}\n\nFull Panchang: ${link.href}`,
        categories: [{ name: 'MARSYS-Panchang/' + group }],
        url: link.href,
      })
    }
  }
  return seen.size
}

// ── buildMuhuratIcs ───────────────────────────────────────────────────────────

/**
 * Build an ICS string for a set of Muhurat Finder result windows.
 *
 * Each window becomes one VEVENT with category MARSYS-Panchang/muhurat.
 * DESCRIPTION includes star rating + breakdown scores.
 *
 * @param windows   Array of MuhuratWindow objects from the finder
 * @param location  Human-readable location string (e.g. "Bhubaneswar, IN")
 * @param eventKey  Event key (e.g. "marriage", "business_start") for context
 */
export function buildMuhuratIcs(
  windows: MuhuratWindow[],
  location: string,
  eventKey?: string,
): string {
  const eventLabel = eventKey ? eventKey.replace(/_/g, ' ') : 'muhurat'
  const cal = ical({
    prodId: PROD_ID,
    name: `Muhurat Finder — ${eventLabel}`,
    method: ICalCalendarMethod.PUBLISH,
    description: `MARSYS-JIS Muhurat windows for ${eventLabel} at ${location}`,
  })

  const sorted = [...windows].sort((a, b) => b.score - a.score)

  sorted.forEach((w, idx) => {
    const start = parseUtc(w.start_utc)
    if (!start) return
    const end = parseUtc(w.end_utc) ?? new Date(start.getTime() + DEFAULT_AUSPICIOUS_DURATION_MS)
    const stars = starsFor(w.star_rating)
    const rank = idx + 1

    const breakdownText = formatBreakdown(w.breakdown)
    const deepLink = `${APP_URL}/panchang`

    cal.createEvent({
      start,
      end,
      summary: `${stars} ${eventLabel} Muhurat #${rank}`,
      description: [
        `Rank #${rank} auspicious window for ${eventLabel}.`,
        `Score: ${w.score.toFixed(2)} (${stars})`,
        '',
        'Score breakdown:',
        breakdownText,
        '',
        `View on MARSYS Panchang: ${deepLink}`,
      ].join('\n'),
      location,
      categories: [{ name: 'MARSYS-Panchang/muhurat' }],
      url: deepLink,
    })
  })

  return cal.toString()
}
