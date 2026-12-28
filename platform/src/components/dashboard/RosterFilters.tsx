'use client'

import { useId } from 'react'
import { Search, SlidersHorizontal, X } from 'lucide-react'
import { DEFAULT_FILTER, WINDOWS } from '@/lib/roster/filter'
import type { FilterState } from '@/lib/roster/types'
import type { ViewMode } from '@/lib/roster/return'

interface RosterFiltersProps {
  filters: FilterState
  view: ViewMode
  places: string[]
  expanded: boolean
  onExpand: (open: boolean) => void
  onFilterChange: (next: Partial<FilterState>) => void
  onViewChange: (view: ViewMode) => void
}

const control = 'min-h-11 min-w-0 max-w-full rounded-md border border-[var(--folio-boundary)] bg-[var(--folio-panel)] px-3 text-base text-[var(--folio-ink)] placeholder:text-[var(--folio-muted)]'

export function RosterFilters({
  filters, view, places, expanded, onExpand, onFilterChange, onViewChange,
}: RosterFiltersProps) {
  const panel = useId()
  const { since, place, preparing, buildMin, buildMax, q } = filters
  const criteria: { label: string; clear: Partial<FilterState> }[] = []
  if (preparing) criteria.push({ label: 'Preparing now', clear: { preparing: false } })
  if (place) criteria.push({ label: place, clear: { place: '' } })
  if (buildMin) criteria.push({ label: `Build ≥ ${buildMin}%`, clear: { buildMin: 0 } })
  if (buildMax < 100) criteria.push({ label: `Build ≤ ${buildMax}%`, clear: { buildMax: 100 } })
  if (since) criteria.push({
    label: WINDOWS.includes(since) ? `Last ${since} days (IST)` : `Since ${since} (IST)`,
    clear: { since: '' },
  })
  return (
    <div data-roster-filters role="group" aria-label="Chart filters and layout">
      <div data-roster-search>
        <Search aria-hidden="true" size={17} />
        <input type="search" aria-label="Search charts" autoComplete="off" spellCheck={false}
          value={q} onChange={e => onFilterChange({ q: e.target.value })}
          placeholder="Search name or place…" className={`${control} w-full`} />
      </div>
      <button type="button" className={`${control} inline-flex items-center gap-2`}
        aria-expanded={expanded} aria-controls={panel} onClick={() => onExpand(!expanded)}>
        <SlidersHorizontal size={16} aria-hidden="true" />
        Filters{criteria.length > 0 && ` (${criteria.length})`}
      </button>
      <div role="group" aria-label="View mode" data-roster-layout
        className="flex items-center rounded-lg border border-[var(--folio-boundary)] bg-[var(--folio-panel)] p-0.5 text-sm">
        {(['grid', 'table'] as const).map(v => (
          <button key={v} type="button" onClick={() => onViewChange(v)} aria-pressed={view === v}
            className={`inline-flex min-h-11 items-center justify-center rounded-md px-3 font-medium capitalize ${
              view === v
                ? 'bg-[var(--folio-selected)] text-[var(--folio-ink)] underline decoration-[var(--folio-action)] underline-offset-4'
                : 'text-[var(--folio-muted)] hover:text-[var(--folio-action)]'
            }`}>
            {v}
          </button>
        ))}
      </div>
      <div id={panel} hidden={!expanded} data-roster-options>
        <select aria-label="Filter by birth place" value={place}
          onChange={e => onFilterChange({ place: e.target.value })} className={control}>
          <option value="">All places</option>
          {places.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
        <label data-roster-build>
          <span>Build ≤ {buildMax}%</span>
          <input type="range" min={buildMin} max={100} step={1} value={buildMax}
            aria-valuetext={`At most ${buildMax}%`}
            onChange={e => onFilterChange({ buildMax: e.target.valueAsNumber })}
            className="min-h-11 min-w-0 flex-1 accent-[var(--folio-action)]" />
        </label>
        <select aria-label="Filter by last activity (IST)" value={since}
          onChange={e => onFilterChange({ since: e.target.value })} className={control}>
          <option value="">Any activity</option>
          {WINDOWS.map(d => <option key={d} value={d}>Last {d} days (IST)</option>)}
          {since && !WINDOWS.includes(since) && <option value={since}>Since {since} (IST)</option>}
        </select>
      </div>
      {(criteria.length > 0 || q) && (
        <div data-roster-active>
          {criteria.map(({ label, clear }, i) => (
            <button type="button" key={i} aria-label={`Remove ${label}`} onClick={() => onFilterChange(clear)}>
              {label}<X aria-hidden="true" size={14} />
            </button>
          ))}
          <button type="button" onClick={e => {
            onFilterChange(DEFAULT_FILTER)
            e.currentTarget.closest('[data-roster-filters]')?.querySelector('input')?.focus()
          }}>Clear all</button>
        </div>
      )}
    </div>
  )
}
