'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ClientCard } from './ClientCard'
import { RosterStatsRibbon } from './RosterStatsRibbon'
import { RosterFilters } from './RosterFilters'
import { RosterTableView } from './RosterTableView'
import { RosterEmptyWizard } from './RosterEmptyWizard'
import {
  DAY, DEFAULT_FILTER, distinctPlaces, distinguishCharts, readLegacyFilters, selectResults, todayStart,
} from '@/lib/roster/filter'
import {
  DEFAULT_SORT, EXIT, HOME, VIEW_KEY, directoryReturn, forgetDirectory, preferredView,
  rememberDirectory, type ViewMode,
} from '@/lib/roster/return'
import type { ChartWithMeta, RosterStats } from '@/lib/roster/types'

interface Props {
  accountId?: string
  snapshot?: string
  charts: ChartWithMeta[]
  stats: RosterStats
  canCreateChart: boolean
}

function subscribeView(listener: () => void) {
  window.addEventListener('storage', listener)
  return () => window.removeEventListener('storage', listener)
}

export function ClientRoster(props: Props) {
  return <Directory key={props.accountId} {...props} />
}

function Directory({ accountId, snapshot, charts, stats, canCreateChart }: Props) {
  const params = useSearchParams()
  const router = useRouter()
  const [legacy] = useState(() => readLegacyFilters(params))
  const [anchor, setAnchor] = useState(() => directoryReturn(accountId))
  const [coveredSnapshot] = useState(() => anchor ? snapshot : null)
  const verified = coveredSnapshot !== snapshot
  const [slow, setSlow] = useState(false)
  const [notice, setNotice] = useState(legacy.ignored ? 'Private or unsupported link filters were ignored.' : '')
  const [filters, setFilters] = useState(anchor?.filters ?? legacy.filters)
  const [sort, setSort] = useState(anchor?.sort ?? DEFAULT_SORT)
  const [expanded, setExpanded] = useState(anchor?.expanded ?? false)
  const preference = useSyncExternalStore(subscribeView, preferredView, (): ViewMode => 'grid')
  const [chosen, setChosen] = useState(anchor?.view)
  const view = chosen ?? preference
  const [today, setToday] = useState(() => todayStart())
  const root = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    // Discard old private bookmarks before another navigation. Never copy the
    // query into history.state. The creation toast owns its existing parameter.
    const url = new URL(window.location.href)
    if ([...url.searchParams.keys()].some(key => key !== 'chart_created')) {
      const created = url.searchParams.get('chart_created')
      url.search = ''
      if (created && charts.some(chart => chart.id === created)) url.searchParams.set('chart_created', created)
      window.history.replaceState(null, '', url.pathname + url.search)
    }
  }, [params, charts])

  useEffect(() => {
    forgetDirectory()
    function reset(event: Event) {
      setAnchor(undefined)
      setNotice('')
      setFilters(DEFAULT_FILTER)
      setExpanded(false)
      setSort(DEFAULT_SORT)
      setChosen(event.type === HOME ? undefined : 'grid')
      const main = document.getElementById('journey-main')
      if (main) main.scrollTop = 0
    }
    window.addEventListener(HOME, reset)
    window.addEventListener(EXIT, reset)
    window.addEventListener('pagehide', reset)
    return () => {
      window.removeEventListener(HOME, reset)
      window.removeEventListener(EXIT, reset)
      window.removeEventListener('pagehide', reset)
    }
  }, [])

  // A refresh can race the navigation that mounted this cached page. Only
  // a new server render can uncover results, never a local transition or timer.
  useEffect(() => {
    if (verified) return
    const first = window.setTimeout(() => router.refresh(), 0)
    const retry = window.setTimeout(() => router.refresh(), 2500)
    const prompt = window.setTimeout(() => setSlow(true), 6000)
    return () => {
      window.clearTimeout(first)
      window.clearTimeout(retry)
      window.clearTimeout(prompt)
    }
  }, [router, verified])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setToday(todayStart())
      router.refresh()
    }, Math.max(0, today + DAY - Date.now()))
    return () => window.clearTimeout(timer)
  }, [router, today])

  const places = useMemo(() => distinctPlaces(charts), [charts])
  const descriptions = useMemo(() => distinguishCharts(charts), [charts])
  const { results, preparingCount } = useMemo(() => selectResults(charts, filters, today), [charts, filters, today])

  useLayoutEffect(() => {
    if (!verified || !anchor) return
    const frame = requestAnimationFrame(() => {
      const target = Array.from(root.current?.querySelectorAll<HTMLAnchorElement>('a[data-chart-id]') ?? [])
        .find(link => link.dataset.chartId === anchor.chartId)
      if (target) {
        const scroller = document.getElementById('journey-main') ?? document.scrollingElement
        if (scroller) scroller.scrollTop = anchor.scrollTop
        const table = target.closest('[data-roster-table]')
        if (table) table.scrollLeft = anchor.scrollLeft
        target.focus({ preventScroll: true })
        target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      } else {
        setNotice('Results changed. The previous chart is no longer in this list.')
        if (!charts.some(c => c.id === anchor.chartId)) setFilters(DEFAULT_FILTER)
        root.current?.querySelector<HTMLElement>('[data-roster-count]')?.focus()
      }
      setAnchor(undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [anchor, verified, charts])

  if (!verified) return (
    <div>
      <p role="status">{slow ? 'Checking chart access is taking longer than usual.' : 'Checking chart access…'}</p>
      {slow && <button type="button" className="j1-btn j1-btn-secondary" onClick={() => router.refresh()}>Retry access check</button>}
    </div>
  )

  return (
    <div data-roster-content ref={root} onClickCapture={event => {
      if (!accountId || event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return
      const link = (event.target as Element).closest<HTMLAnchorElement>('a[data-chart-id]')
      const chartId = link?.dataset.chartId
      if (!link || !chartId || !results.some(chart => chart.id === chartId)) return
      rememberDirectory({
        accountId, chartId, filters, view, sort, expanded,
        scrollTop: document.getElementById('journey-main')?.scrollTop ?? window.scrollY,
        scrollLeft: link.closest('[data-roster-table]')?.scrollLeft ?? 0,
      })
    }}>
      {notice && <p className="text-sm text-[var(--folio-attention)]">{notice}</p>}
      {charts.length === 0 ? (
        <div tabIndex={-1} data-roster-count><RosterEmptyWizard canCreateChart={canCreateChart} /></div>
      ) : (
        <>
          <RosterFilters filters={filters} view={view} places={places} expanded={expanded} onExpand={setExpanded}
            onFilterChange={patch => {
              setNotice('')
              setFilters(current => ({ ...current, ...patch }))
            }}
            onViewChange={next => {
              setChosen(next)
              try { window.localStorage.setItem(VIEW_KEY, next) } catch { /* keep the in-memory choice */ }
            }}
          />
          <RosterStatsRibbon count={results.length} total={charts.length} preparingCount={preparingCount}
            preparing={filters.preparing} onToggle={() => setFilters(f => ({ ...f, preparing: !f.preparing }))} />
          {results.length === 0 ? (
            <p className="py-10 text-center text-sm text-[var(--folio-muted)]">No charts match the current filters.</p>
          ) : view === 'table' ? (
            <RosterTableView charts={results} descriptions={descriptions} sort={sort} onSortChange={setSort} />
          ) : (
            <div data-roster-grid>
              {results.map(chart => <ClientCard key={chart.id} chart={chart} description={descriptions.get(chart.id)} />)}
            </div>
          )}
          {canCreateChart && stats.consumedToday !== null && (
            <p data-roster-activity>
              Charts with new consultations today <strong>{stats.consumedToday}</strong> · All charts, all users · IST
            </p>
          )}
        </>
      )}
    </div>
  )
}
