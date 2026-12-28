import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { deriveChartReadiness } from '@/lib/build/readiness/model'
import { consultationNote, readinessDisplay } from '@/lib/build/readiness/presentation'
import type { ChartReadiness, ReadinessThroughputRow } from '@/lib/build/readiness/types'
import { DirectoryReadiness, readinessSummary } from '@/components/dashboard/DirectoryReadiness'
import { ChartReadinessBand } from '../ChartReadinessBand'

function asset(asset_id: string, state = 'lit'): ReadinessThroughputRow {
  return { asset_id, state, rows_written: null }
}
const assets = ['ga_chart', 'bo_chart', 'ka_timing', 'ph_chart', 'mi_chart'].map(id => asset(id))
const run = (state: string) => ({ state, id: 'hidden-run-id', last_error: 'private-trace' })

function surfaces(r: ChartReadiness) {
  render(
    <>
      <div data-testid="card"><DirectoryReadiness readiness={r} chartName="Chart" /></div>
      <div data-testid="table"><DirectoryReadiness readiness={r} chartName="Chart" compact /></div>
      <ChartReadinessBand readiness={r} chartId="chart" canBuild={false} />
    </>,
  )
  return ['card', 'table', 'chart-readiness-band'].map(id => within(screen.getByTestId(id)))
}

describe('one preparation projection across chart, table and card', () => {
  it.each([
    [[], 0, 0],
    [[asset('ga_primary'), asset('ga_other', 'error')], 1, 17],
    [assets.slice(0, 1), 2, 33],
    [assets.slice(0, 2), 3, 50],
    [assets.slice(0, 3), 4, 67],
    [assets.slice(0, 4), 5, 83],
    [assets, 6, 100],
  ] as const)('keeps the authoritative numerator and existing percentage for %j', (rows, count, percent) => {
    const r = deriveChartReadiness({ throughput: [...rows], latestRun: null })
    expect(r.completedLayerCount).toBe(count)
    expect(r.percent).toBe(percent)
    for (const surface of surfaces(r)) {
      expect(surface.getByText(`${count} of 6 layers complete`)).toBeInTheDocument()
      expect(surface.getByRole('progressbar')).toHaveAttribute('aria-valuenow', String(percent))
      expect(surface.getByRole('progressbar')).toHaveAttribute('aria-valuetext', readinessSummary(r))
    }
    if (!count) expect(screen.getByText(/shared foundation, not counted yet/)).toBeInTheDocument()
  })

  it('does not reverse a percentage or count the visible foundation on an older snapshot', () => {
    const r = deriveChartReadiness({ throughput: assets.slice(0, 2), latestRun: null })
    delete r.completedLayerCount
    expect(readinessDisplay(r).progress).toBeNull()
    expect(readinessSummary(r)).toBe('Partially built')
  })

  it.each(['completed', 'failed', 'stopped'])('keeps a Kāla issue separate from a %s last attempt', state => {
    const r = deriveChartReadiness({
      throughput: [...assets.slice(0, 2), asset('ka_timing', 'error')],
      unresolvedFailure: { assets: 1, dispatchFailed: false },
      latestRun: run(state),
    })
    expect(r.state).toBe('failed')
    for (const surface of surfaces(r)) {
      expect(surface.getByText('3 of 6 layers complete')).toBeInTheDocument()
      expect(surface.getByText(/Kāla needs attention/)).toBeInTheDocument()
      expect(surface.getByText(new RegExp(`Latest run ${state}`))).toBeInTheDocument()
      if (state === 'completed') expect(surface.queryByText(/failed/i)).not.toBeInTheDocument()
    }
    expect(document.body.textContent).not.toMatch(/private-trace|hidden-run-id|Nirmāṇa/)
    expect(consultationNote(r)).toMatch(/depends on your question/)
  })

  it.each(['planned', 'paused', 'running'])('keeps %s preparation separate from permission', state => {
    const r = deriveChartReadiness({ throughput: assets, latestRun: { ...run(state), scope: 'global' } })
    expect(r.preparationDataUnavailable).toBe(true)
    expect(readinessDisplay(r).needsReview).toBe(state === 'paused')
    expect(readinessDisplay(r).attempt).toBe(
      state === 'planned' ? 'Preparation queued' : state === 'paused' ? 'Preparation paused' : 'Preparation in progress',
    )
    expect(consultationNote(r)).toMatch(/readings are paused/)
  })

  it('represents background recalibration without obscuring a separate preparation block', () => {
    const latestRun = { ...run('running'), scope: 'asset', planned_assets: ['mi_pramana'] }
    const ready = deriveChartReadiness({ throughput: assets, latestRun })
    expect(ready.state).toBe('ready')
    expect(consultationNote(ready)).toMatch(/does not pause/)
    const stale = deriveChartReadiness({ throughput: [...assets, asset('ga_other', 'stale')], latestRun })
    expect(consultationNote(stale)).toMatch(/readings are paused/)
  })

  it('keeps an unsuccessful small refresh separate from preparation failure', () => {
    const r = deriveChartReadiness({
      throughput: assets, latestRun: run('stopped'), unresolvedFailure: { assets: 0, dispatchFailed: false },
    })
    expect(r.state).toBe('ready')
    expect(readinessSummary(r)).toContain('Previous chart still in use')
    expect(readinessDisplay(r).needsReview).toBe(false)
    expect(consultationNote(null)).toContain('unknown')
  })

  it.each([
    { throughput: [asset('ga_chart', 'stale')], latestRun: null },
    { throughput: assets, latestRun: run('failed') },
    { throughput: assets, latestRun: { ...run('failed'), last_error: 'JOB_DISPATCH_FAILED hidden' } },
    {
      throughput: assets, latestRun: run('completed'),
      unresolvedFailure: { assets: 1, dispatchFailed: false, preparationRetryAssets: ['bo_chart'] },
    },
  ])('respects current rights on failure, rebuild and retry %#', input => {
    const r = deriveChartReadiness(input)
    const { rerender } = render(<ChartReadinessBand readiness={r} chartId="chart" canBuild />)
    expect(screen.getByRole('link', { name: 'View preparation details' })).toHaveAttribute('href', '/clients/chart/nirmana')
    rerender(<ChartReadinessBand readiness={r} chartId="chart" canBuild={false} />)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByText(/ask the chart owner/i)).toBeInTheDocument()
    expect(document.body.innerHTML).not.toMatch(/nirmana|nirmāṇa|JOB_DISPATCH|bo_chart/i)
  })
})
