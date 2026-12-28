import type { ChartWithMeta, FilterState } from './types'

export const DEFAULT_FILTER: FilterState = {
  q: '', place: '', preparing: false, buildMin: 0, buildMax: 100, since: '',
}

// Fold transliterated Latin accents without erasing Indic vowel marks.
function searchKey(value: string) {
  return value.trim().toLowerCase().normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize()
}

export function isPreparing(chart: ChartWithMeta) {
  // A background recalibration can have an active run while remaining ready.
  return chart.readiness.state === 'building'
}

export const WINDOWS = ['7', '30', '90']
export const DAY = 86400000
const IST = 330 * 60000

/** Inclusive calendar days in India, matching the directory activity metric. */
export function todayStart(now = Date.now()) {
  return Math.floor((now + IST) / DAY) * DAY - IST
}

export function applyFilters(charts: ChartWithMeta[], f: FilterState, today = todayStart()): ChartWithMeta[] {
  const q = searchKey(f.q)
  const cutoff = WINDOWS.includes(f.since)
    ? today - (Number(f.since) - 1) * DAY
    : Date.parse(f.since) - IST
  return charts.filter((c) => {
    if (q && !searchKey(c.name ?? '').includes(q) && !searchKey(c.birth_place ?? '').includes(q)) return false
    if (f.place && c.birth_place !== f.place) return false
    if (f.preparing && !isPreparing(c)) return false
    if (c.readiness.percent < f.buildMin || c.readiness.percent > f.buildMax) return false
    if (f.since && !(c.lastLayerActivity && Date.parse(c.lastLayerActivity) >= cutoff)) return false
    return true
  })
}

export function selectResults(charts: ChartWithMeta[], filters: FilterState, today = todayStart()) {
  const matches = applyFilters(charts, { ...filters, preparing: false }, today)
  const preparing = matches.filter(isPreparing)
  return { results: filters.preparing ? preparing : matches, preparingCount: preparing.length }
}

/** Accept only unambiguous, non-personal legacy filters. Never echo private parameters. */
export function readLegacyFilters(params: URLSearchParams) {
  const filters = { ...DEFAULT_FILTER }
  let ignored = false
  for (const [key, value] of params) {
    if (key === 'chart_created') continue
    if (params.getAll(key).length === 1) {
      if ((key === 'buildMin' || key === 'buildMax') && /^(?:100|[1-9]?\d)$/.test(value)) {
        filters[key] = Number(value)
        continue
      }
      if (key === 'since' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
          Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value)) {
        filters.since = value
        continue
      }
    }
    ignored = true
  }
  if (filters.buildMin > filters.buildMax) {
    filters.buildMin = 0
    filters.buildMax = 100
    ignored = true
  }
  return { filters, ignored }
}

export function distinctPlaces(charts: ChartWithMeta[]): string[] {
  return [...new Set(charts.map((c) => c.birth_place).filter(Boolean))].sort()
}

/** Stable within the permitted directory, even after a search or sort. */
export function distinguishCharts(charts: ChartWithMeta[]) {
  const groups = new Map<string, ChartWithMeta[]>()
  for (const chart of charts) {
    const name = searchKey(chart.name ?? '')
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name)!.push(chart)
  }
  const descriptions = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const years = group.map(chart => String(chart.birth_date).match(/^\d{4}/)?.[0])
    const uniqueYears = years.every(Boolean) && new Set(years).size === group.length
    group.forEach((chart, i) => descriptions.set(chart.id,
      uniqueYears ? `Born ${years[i]}` : `Chart ${i + 1} of ${group.length}`))
  }
  return descriptions
}
