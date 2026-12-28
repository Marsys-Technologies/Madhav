import { describe, expect, it } from 'vitest'
import type { ChartWithMeta } from './types'
import { applyFilters, DAY, DEFAULT_FILTER, distinguishCharts, readLegacyFilters, todayStart } from './filter'

function entry(id: string, lastLayerActivity: string | null, year = 2000) {
  return {
    id, name: 'Āśā', birth_date: `${year}-01-01`, lastLayerActivity, readiness: { percent: 0 },
  } as ChartWithMeta
}

describe('directory filters', () => {
  it('rolls the inclusive activity window at midnight IST while custom dates stay fixed', () => {
    const today = todayStart(Date.parse('2026-12-31T18:30:00Z'))
    expect(new Date(today).toISOString()).toBe('2026-12-31T18:30:00.000Z')
    const charts = [
      entry('start', '2026-12-25T18:30:00Z'), entry('before', '2026-12-25T18:29:59Z'),
      entry('today', '2027-01-01T06:30:00Z'), entry('missing', null),
    ]
    const ids = (since: string, day: number) => applyFilters(charts, { ...DEFAULT_FILTER, since }, day).map(c => c.id)
    expect(ids('7', today)).toEqual(['start', 'today'])
    expect(ids('7', today + DAY)).toEqual(['today'])
    expect(ids('2026-12-26', today + DAY)).toEqual(['start', 'today'])
  })

  it.each(['since=2026-02-29', 'buildMin=92&buildMax=91', 'buildMax=101', 'buildMin=1&buildMin=2', 'place=Pune', 'q=name'])(
    'rejects private or malformed parameters in %s', query => {
      expect(readLegacyFilters(new URLSearchParams(query))).toEqual({ filters: DEFAULT_FILTER, ignored: true })
    })

  it('uses year only if needed and unique, never full birth details', () => {
    const charts = [entry('first', null), entry('second', null, 2001)]
    expect(distinguishCharts(charts.slice(0, 1)).size).toBe(0)
    expect([...distinguishCharts(charts).values()]).toEqual(['Born 2000', 'Born 2001'])
  })
})
