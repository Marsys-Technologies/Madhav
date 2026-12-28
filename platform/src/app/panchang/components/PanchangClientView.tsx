'use client'

/**
 * PanchangClientView — client-side wrapper that reads URL params and drives
 * the PanchangHeader + PrimaryStrip with live data via usePanchangDay.
 *
 * The server component (page.tsx) renders this with SSR-fetched initialData
 * to avoid a loading flash on first load. Subsequent navigation (date/location
 * changes) is handled client-side via usePanchangDay.
 *
 * Phase: 4C-4-S1 / 4C-4-S4 (edge-state polish); 4C-5 (chartId state + native_context)
 */

import { useCallback, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { parseISO, isAfter, addYears } from 'date-fns'
import { PanchangHeader, resolveChartId, resolveDate, resolveLocation, PRESET_LOCATIONS } from './PanchangHeader'
import { PrimaryStrip } from './PrimaryStrip'
import { TimingsPanel } from './TimingsPanel'
import { PlanetaryGrid } from './PlanetaryGrid'
import { usePanchangDay, type PanchangDay } from '../hooks/usePanchangDay'
import { SpecialYogasList } from './SpecialYogasList'
import { ChoghadiyaPanel } from './ChoghadiyaPanel'
import { HoraPanel } from './HoraPanel'
import { ActionBar } from './ActionBar'
import { PanchangChartContext } from './AskMadhavLink'

interface PanchangClientViewProps {
  /** Server-rendered initial data — used as TanStack Query initialData to skip first fetch */
  initialData: PanchangDay | null
  initialDate: string
  initialLat?: number
  initialLon?: number
  fixedChartId?: string
}

export function PanchangClientView({
  initialData,
  initialDate,
  initialLat = PRESET_LOCATIONS[0].lat,
  initialLon = PRESET_LOCATIONS[0].lon,
  fixedChartId,
}: PanchangClientViewProps) {
  const searchParams = useSearchParams()
  const date = resolveDate(searchParams, fixedChartId ? initialDate : undefined)
  const location = resolveLocation(searchParams)

  // General Almanac waits for the header to resolve an entitled selection.
  const requestedChartId = resolveChartId(searchParams)
  const [selection, setSelection] = useState<{ requestedChartId: string | null; chartId: string | null }>()
  const onChartIdChange = useCallback((chartId: string | null) => {
    setSelection({ requestedChartId, chartId })
  }, [requestedChartId])
  const chartId = selection?.requestedChartId === requestedChartId ? selection.chartId : null
  const selectedChartId = fixedChartId ?? chartId

  // Ephemeris range: Swiss Ephemeris supports ~5400 BCE – 5400 CE.
  // For practical purposes, flag dates beyond +100 years as "beyond range".
  const EPHEMERIS_CEILING = addYears(new Date(), 100)
  const isBeyondEphemeris = (() => {
    try { return isAfter(parseISO(date), EPHEMERIS_CEILING) } catch { return false }
  })()

  // Polar latitude: abs(lat) >= 66.5° — sun may not rise/set.
  const isPolarLat = Math.abs(location.lat) >= 66.5

  const { data, nativeContext, isLoading, isError, refetch } = usePanchangDay({
    date,
    lat: location.lat,
    lon: location.lon,
    tzOffsetMinutes: 330,
    chartId: selectedChartId,
    initialData,
    // Skip fetching if we know the request can't succeed
    enabled: !isBeyondEphemeris,
  })

  const handleRetry = useCallback(() => { void refetch() }, [refetch])

  const view = (
    <div className="flex min-h-full flex-col">
      {!fixedChartId && <h1 className="sr-only">General Panchang</h1>}
      <PanchangHeader
        initialDate={initialDate}
        initialLocation={{ id: 'bhubaneswar', label: 'Bhubaneswar', lat: initialLat, lon: initialLon }}
        onChartIdChange={onChartIdChange}
        fixedChartId={fixedChartId}
      />

      {/* Edge: date beyond ephemeris range */}
      {isBeyondEphemeris && (
        <div className="mx-auto max-w-4xl px-4 py-6 w-full">
          <div className="rounded-xl border border-[rgba(212,175,55,0.14)] bg-[rgba(28,28,26,0.50)] px-5 py-6 text-center">
            <p className="font-serif text-lg" style={{ color: 'var(--brand-gold)' }}>
              ॥ Beyond Ephemeris Range ॥
            </p>
            <p className="mt-2 text-sm text-[var(--folio-muted)]">
              This date is beyond the supported ephemeris range. Please select a date within the next 100 years.
            </p>
          </div>
        </div>
      )}

      {/* Edge: polar latitude — sunrise N/A */}
      {isPolarLat && !isBeyondEphemeris && (
        <div className="mx-auto max-w-4xl px-4 pt-4 w-full">
          <div className="rounded-lg border border-[rgba(212,175,55,0.12)] bg-[rgba(212,175,55,0.04)] px-4 py-3 flex items-start gap-3">
            <span style={{ color: 'rgba(212,175,55,0.70)' }} aria-hidden="true">⚠</span>
            <p className="text-sm" style={{ color: 'rgba(212,175,55,0.80)' }}>
              <strong>Sunrise N/A</strong> — this location is currently in polar twilight. Timings that
              depend on sunrise (Rahu Kalam, Choghadiya, etc.) may be unavailable or approximate.
            </p>
          </div>
        </div>
      )}

      {/* Error: sidecar 500 or network failure */}
      {isError && !isBeyondEphemeris && (
        <div role="alert" className="mx-auto max-w-4xl px-4 py-6 w-full">
          <div className="rounded-xl border border-[rgba(212,175,55,0.14)] bg-[rgba(28,28,26,0.50)] px-5 py-6 text-center">
            <p className="font-serif text-lg" style={{ color: 'var(--brand-gold)' }}>
              ॥ Data Unavailable ॥
            </p>
            <p className="mt-2 text-sm text-[var(--folio-muted)]">
              The almanac could not be loaded for this date and location. Try again or choose another date.
            </p>
            <button
              onClick={handleRetry}
              className="mt-4 min-h-11 rounded-lg border border-[rgba(212,175,55,0.25)] bg-[rgba(212,175,55,0.08)] px-4 py-2 text-sm font-medium transition-colors hover:bg-[rgba(212,175,55,0.14)]"
              style={{ color: 'var(--brand-gold)' }}
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {isLoading && !data && (
        <div className="mx-auto w-full min-w-0 max-w-4xl px-4 py-6">
          <p role="status" className="mb-3 rounded-md bg-[var(--folio-panel)] px-3 py-2 text-sm text-[var(--folio-muted)]">
            Loading almanac…
          </p>
          <div aria-hidden="true" className="rounded-xl border border-[rgba(212,175,55,0.14)] bg-[rgba(28,28,26,0.50)] overflow-hidden">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center justify-between px-5 py-4 border-b border-[rgba(212,175,55,0.08)] last:border-0"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="h-4 w-20 max-w-full rounded bg-[rgba(212,175,55,0.10)] motion-safe:animate-pulse" />
                  <div className="h-5 w-32 max-w-full rounded bg-[rgba(212,175,55,0.14)] motion-safe:animate-pulse" />
                </div>
                <div className="h-4 w-16 max-w-full rounded bg-[rgba(212,175,55,0.08)] motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </div>
      )}

      {data && (
        <>
          <PrimaryStrip
            angas={data.angas}
            tzOffsetMinutes={330}
            date={date}
            nativeContext={nativeContext}
            panchangContext={data}
          />

          {/* Timings + Planetary Grid — two-column on md+, stacked on mobile (§4.2) */}
          <div className="mx-auto max-w-4xl px-4 pb-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <TimingsPanel
                timings={data.timings}
                tzOffsetMinutes={330}
              />
              <PlanetaryGrid
                planets={data.planets as Record<string, never> | null}
                nativeContext={nativeContext}
                panchangContext={data}
              />
            </div>
          </div>

          {/* Active Special Yogas (§4.2 — below timings/planetary) */}
          <div className="mx-auto max-w-4xl px-4 pb-4">
            <SpecialYogasList
              specialYogas={data.special_yogas}
              tzOffsetMinutes={330}
              nativeContext={nativeContext}
              panchangContext={data}
            />
          </div>

          {/* Choghadiya + Hora — collapsible panels (§4.2 — collapsed by default) */}
          <div className="mx-auto max-w-4xl px-4 pb-6 flex flex-col gap-3">
            <ChoghadiyaPanel
              choghadiya={data.raw['choghadiya']}
              tzOffsetMinutes={330}
            />
            <HoraPanel
              hora={data.hora}
              tzOffsetMinutes={330}
            />
          </div>
        </>
      )}

      {/* Action Bar — sticky bottom on mobile, inline on desktop (§4.2) */}
      {/* 4C-8: panchangContext passed for Ask-Madhav deep link injection */}
      <div className="mt-auto">
        <ActionBar date={date} panchangContext={data ?? undefined} fixedChartId={fixedChartId} selectedChartId={chartId} />
      </div>
    </div>
  )

  return <PanchangChartContext.Provider value={{ fixedChartId, selectedChartId: chartId }}>{view}</PanchangChartContext.Provider>
}
