import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ClientRoster } from '../ClientRoster'
import type { ChartWithMeta } from '@/lib/roster/types'

import { EXIT, HOME, VIEW_KEY, forgetDirectory, directoryReturn } from '@/lib/roster/return'

const { useSearchParams, refresh, replace } = vi.hoisted(() => ({
  useSearchParams: vi.fn(), refresh: vi.fn(), replace: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: (props: React.ComponentProps<'a'>) => <a {...props} onClick={e => e.preventDefault()} />,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh }),
  usePathname: () => '/dashboard',
  useSearchParams,
}))

const chart: ChartWithMeta = {
  id: 'q1-chart',
  client_id: 'q1-admin',
  owner_id: 'q1-admin',
  native_id: 'q1-native',
  name: 'Fictional Chart',
  birth_date: '1992-04-03',
  birth_time: '09:30',
  birth_place: 'Cuttack',
  birth_lat: null,
  birth_lng: null,
  ayanamsa: 'lahiri',
  house_system: 'whole_sign',
  created_at: '2026-11-10T00:00:00Z',
  readiness: {
    state: 'not-built',
    percent: 0,
    label: 'Not built',
    layerPips: [],
    lastActivity: null,
    activeRunId: null,
    latestRunId: null,
    latestError: null,
  },
  pyramidPercent: 0,
  lastLayerActivity: null,
  buildState: null,
  layerPips: [],
  canBuild: false,
}

const emptyStats = {
  total: 0,
  inActiveBuild: 0,
  consumedToday: 0,
  predictionsOverdue: 0,
}

describe('ClientRoster empty states', () => {
  beforeEach(() => {
    useSearchParams.mockReturnValue(new URLSearchParams())
  })

  it('tells an empty guest to ask an administrator for chart access', () => {
    render(<ClientRoster charts={[]} stats={emptyStats} canCreateChart={false} />)

    expect(screen.getByRole('heading', { name: 'No charts available' })).toBeInTheDocument()
    expect(screen.getByText(/ask a madhav administrator to share a chart with you/i)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /add first chart/i })).not.toBeInTheDocument()
  })

  it('keeps the first-chart creation link for an administrator', () => {
    render(<ClientRoster charts={[]} stats={emptyStats} canCreateChart />)

    expect(screen.getByRole('link', { name: /add first chart/i })).toHaveAttribute('href', '/clients/new')
  })

  it('keeps the no-matches state for a guest whose chart was filtered out', () => {
    render(<ClientRoster charts={[chart]} stats={{ ...emptyStats, total: 1 }} canCreateChart={false} />)

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } })
    expect(screen.getByText('No charts match the current filters.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'No charts available' })).not.toBeInTheDocument()
  })
})

const list = [
  { ...chart, id: 'one', name: 'Āśā' },
  { ...chart, id: 'two', name: 'Āśā' },
  { ...chart, id: 'three', name: 'Rāma', birth_place: 'Pune' },
]
const props = { accountId: 'account', snapshot: 'cached', charts: list, canCreateChart: false, stats: emptyStats }
const search = () => screen.getByRole('searchbox')
const type = (value: string) => fireEvent.change(search(), { target: { value } })
const table = () => fireEvent.click(screen.getByRole('button', { name: /table/i }))

describe('private directory working set', () => {
  beforeEach(() => {
    useSearchParams.mockReturnValue(new URLSearchParams())
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    forgetDirectory()
    localStorage.clear()
    window.history.replaceState(null, '', '/dashboard')
  })

  it.each(['grid', 'table'])('preserves rapid typing, composition, accents, paste and clear in %s', layout => {
    render(<ClientRoster {...props} />)
    if (layout === 'table') table()
    fireEvent.compositionStart(search())
    for (const q of ['r', 'ra', 'ram', 'rama', 'rāma', 'ra']) {
      type(q)
      expect(search()).toHaveValue(q)
    }
    fireEvent.compositionEnd(search())
    expect(screen.getByRole('link')).toHaveAttribute('href', '/clients/three')
    type('Cuttack')
    expect(screen.getByRole('link', { name: /Chart 1 of 2/ })).toHaveAttribute('href', '/clients/one')
    expect(screen.getByRole('link', { name: /Chart 2 of 2/ })).toHaveAttribute('href', '/clients/two')
    type('nobody')
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('0 of 3 charts')
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(screen.getAllByRole('link')).toHaveLength(3)
    expect(search()).toHaveFocus()
    expect(replace).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    expect(window.location.search).toBe('')
    expect(window.history.state).toBeNull()
    expect(sessionStorage.length).toBe(0)
  })

  it('strips incoming private criteria, exposes a valid historical cutoff and ignores unknown values', () => {
    const params = new URLSearchParams('q=private&place=Pune&since=2020-02-29&buildMax=99&dasha=x&buildMin=bad')
    useSearchParams.mockReturnValue(params)
    window.history.replaceState(null, '', '/dashboard?' + params)
    render(<ClientRoster {...props} />)
    expect(search()).toHaveValue('')
    expect(window.location.search).toBe('')
    expect(screen.getByText(/unsupported link filters/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Filters (2)' }))
    expect(screen.getByLabelText(/last activity/)).toHaveDisplayValue('Since 2020-02-29 (IST)')
    expect(screen.getByRole('slider')).toHaveValue('99')
    expect(screen.getByRole('slider')).toHaveAttribute('step', '1')
    fireEvent.click(screen.getByRole('button', { name: /Remove Since/ }))
    fireEvent.change(screen.getByLabelText(/birth place/), { target: { value: 'Pune' } })
    expect(screen.getByRole('link')).toHaveAttribute('href', '/clients/three')
    expect(window.location.search).toBe('')
    expect(localStorage.length).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(screen.getAllByRole('link')).toHaveLength(3)
  })

  it('survives denied reads, quota errors and invalid preferences', () => {
    localStorage.setItem(VIEW_KEY, 'bad')
    const first = render(<ClientRoster {...props} />)
    expect(screen.queryByRole('table')).toBeNull()
    first.unmount()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('', 'SecurityError') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
    render(<ClientRoster {...props} />)
    table()
    type('asa')
    expect(screen.getByRole('table')).toBeVisible()
    fireEvent.click(screen.getAllByRole('link')[0])
    expect(directoryReturn('account')?.filters.q).toBe('asa')
  })

  it('checks access once on return, then restores input, sort and focus', async () => {
    const previous = render(<ClientRoster {...props} />)
    type('asa')
    table()
    fireEvent.click(screen.getByRole('button', { name: /Sort by name/ }))
    fireEvent.click(screen.getAllByRole('link')[1])
    previous.unmount()
    const back = render(<ClientRoster {...props} />)
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
    expect(screen.getByRole('status')).toHaveTextContent('Checking chart access')
    expect(screen.queryByRole('link')).toBeNull()
    back.rerender(<ClientRoster {...props} snapshot="fresh" />)
    await waitFor(() => expect(screen.getAllByRole('link')[1]).toHaveFocus())
    expect(refresh).toHaveBeenCalledOnce()
    expect(search()).toHaveValue('asa')
    expect(screen.getByRole('button', { name: /currently descending/ })).toBeVisible()
    expect(directoryReturn('account')).toBeUndefined()
  })

  it('drops the draft if the selected grant is missing and focuses the result count', async () => {
    const previous = render(<ClientRoster {...props} />)
    type('Pune')
    fireEvent.click(screen.getByRole('link'))
    previous.unmount()
    const back = render(<ClientRoster {...props} />)
    back.rerender(<ClientRoster {...props} snapshot="fresh" charts={list.slice(0, 2)} />)
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus())
    expect(search()).toHaveValue('')
    expect(screen.getByText(/Results changed/)).toBeVisible()
    expect(screen.getAllByRole('link')).toHaveLength(2)
  })

  it('keeps cached records covered through slow refresh, retry and Home', () => {
    const previous = render(<ClientRoster {...props} />)
    fireEvent.click(screen.getAllByRole('link')[0])
    previous.unmount()
    vi.useFakeTimers()
    try {
      const back = render(<ClientRoster {...props} />)
      act(() => { vi.advanceTimersByTime(6100) })
      expect(refresh).toHaveBeenCalledTimes(2)
      fireEvent.click(screen.getByRole('button', { name: 'Retry access check' }))
      expect(refresh).toHaveBeenCalledTimes(3)
      act(() => { window.dispatchEvent(new Event(HOME)) })
      expect(screen.queryByRole('link')).toBeNull()
      back.rerender(<ClientRoster {...props} snapshot="fresh" charts={[]} />)
      expect(screen.queryByRole('link')).toBeNull()
      expect(screen.getByText('No charts available')).toBeVisible()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([HOME, EXIT])('forgets the draft on %s and on account changes', event => {
    const current = render(<ClientRoster {...props} />)
    type('Cuttack')
    fireEvent.click(screen.getAllByRole('link')[0])
    act(() => { window.dispatchEvent(new Event(event)) })
    expect(search()).toHaveValue('')
    expect(directoryReturn('account')).toBeUndefined()
    type('Pune')
    fireEvent.click(screen.getByRole('link'))
    current.rerender(<ClientRoster {...props} accountId="other" />)
    expect(search()).toHaveValue('')
    expect(directoryReturn('account')).toBeUndefined()
  })
})

describe('permitted population', () => {
  beforeEach(() => {
    useSearchParams.mockReturnValue(new URLSearchParams())
  })

  it('preparing shortcut filters exactly the counted IDs and excludes usable recalibration', () => {
    const preparing = { ...chart.readiness, state: 'building' as const, percent: 100, label: 'Building' }
    const charts = [
      ...list,
      { ...chart, id: 'building', readiness: preparing },
      { ...chart, id: 'another', birth_place: 'Other', readiness: preparing },
      { ...chart, id: 'recalibrating', readiness: {
        ...chart.readiness, state: 'ready' as const, activeRunId: 'run', activeRunBlocksReadings: false,
      } },
    ]
    render(<ClientRoster {...props} charts={charts} />)
    expect(screen.getByText('Preparing now · 2')).toBeVisible()
    type('Cuttack')
    fireEvent.click(screen.getByText('Preparing now · 1'))
    expect(screen.getByRole('link')).toHaveAttribute('href', '/clients/building')
    type('Pune')
    expect(screen.queryByRole('button', { name: 'Preparing now · 0' })).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Preparing now' }))
    expect(screen.getByRole('link')).toHaveAttribute('href', '/clients/three')
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(screen.getAllByRole('link')).toHaveLength(charts.length)
  })

  it('shows only the operator a scoped activity count and suppresses unavailable counts', () => {
    const view = render(<ClientRoster {...props} />)
    expect(screen.queryByText(/new consultations/)).toBeNull()
    view.rerender(<ClientRoster {...props} canCreateChart />)
    expect(screen.getByText(/new consultations/)).toHaveTextContent(/today 0 · All charts, all users · IST/)
    view.rerender(<ClientRoster {...props} canCreateChart stats={{ ...emptyStats, consumedToday: null }} />)
    expect(screen.queryByText(/new consultations/)).toBeNull()
  })
})
