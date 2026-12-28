import { readDashboardProfile } from '@/lib/auth/pageIdentity'
import { readAdminDashboardCharts, readLegacyGuestDashboardCharts } from '@/lib/roster/pageIdentity'
import { getServerUser } from '@/lib/firebase/server'
import { ClientRoster } from '@/components/dashboard/ClientRoster'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import type { Chart } from '@/lib/db/types'
import { isPreparing } from '@/lib/roster/filter'
import { fetchConsumedTodayCount } from '@/lib/roster/stats'
import type { ChartWithMeta, RosterStats } from '@/lib/roster/types'
import { PageTitle } from '@/components/journey1/Titles'
import { emptyChartReadiness, getChartReadinessMap } from '@/lib/charts/readiness'
import { ChartCreatedToast } from '@/components/brahma/ChartCreatedToast'
import styles from './folio.module.css'

type DashboardProps = {
  searchParams?: Promise<{ chart_created?: string | string[] }>
}

const CHART_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A return hint is not proof that a chart was just created. Reject ambiguous
 * values here before any client-side URL cleanup can collapse duplicates. */
function savedChart(value: string | string[] | undefined, charts: ChartWithMeta[]) {
  if (typeof value !== 'string' || !CHART_ID.test(value)) return null
  const matches = charts.filter(chart => chart.id === value)
  if (matches.length !== 1 || !matches[0].canBuild) return null
  const { id, name } = matches[0]
  return { id, name }
}

/**
 * Dashboard — role-gated roster (Unit 3.consult_nav, Commit 1).
 *
 * Role behavior:
 *   - super_admin → all charts in roster (admin surfaces available via nav rail).
 *   - guest → owned (owner_id) + granted (chart_grants) charts only.
 *     A single-chart guest is NOT auto-redirected — they land on the dashboard
 *     just like a multi-chart guest, but with one card. They can still pick a
 *     chart, and after 2c sharing widens their roster, they have a single place
 *     to switch among them.
 *
 * Tier/depth selectors are not rendered anywhere (tier excision: concurrent unit).
 */
export default async function DashboardPage({ searchParams }: DashboardProps) {
  const user = await getServerUser()
  if (!user) redirect('/login')

  const profileResult = await readDashboardProfile(user.uid)
  const profile = (profileResult.rows[0] ?? null) as { id: string; role: string } | null

  // Resolve role — legacy 'client' is treated as 'guest' until migration 082 fully applies.
  const role: 'super_admin' | 'guest' =
    profile?.role === 'super_admin' ? 'super_admin' : 'guest'
  const canCreateChart = role === 'super_admin'

  // Identity legacy listing contract: client_id remains included alongside owner/grants.
  // Fetch the roster:
  //   super_admin → every chart in the system.
  //   guest       → owned (owner_id) ∪ granted (chart_grants) charts.
  // Always returns; no auto-redirect on the "single chart" guest case
  // (per Unit 3.consult_nav scope: "stop auto-redirecting a single-chart guest").
  const chartsResult = role === 'super_admin'
    ? await readAdminDashboardCharts()
    : await readLegacyGuestDashboardCharts(user.uid)
  const charts = chartsResult.rows as unknown as Chart[]

  const chartIds = charts.map((c) => c.id)

  // Readiness (asset_throughput + latest build_runs) and consumed-today depend on
  // chartIds but are independent of each other — run in parallel. Readiness comes
  // from the shared resolver so the directory, workspace and Paripraśna gate agree.
  const [readinessMap, consumedToday] = await Promise.all([
    getChartReadinessMap(chartIds),
    role === 'super_admin' ? fetchConsumedTodayCount(chartIds) : null,
  ])

  const chartsWithMeta: ChartWithMeta[] = charts.map((c) => {
    const readiness = readinessMap.get(c.id) ?? emptyChartReadiness()
    return {
      ...c,
      readiness,
      pyramidPercent: readiness.percent,
      lastLayerActivity: readiness.lastActivity,
      buildState: null,
      layerPips: readiness.layerPips,
      // BUILD = owner/super_admin only (Phase 2B). View-grantees get canBuild=false → disabled affordance.
      canBuild: role === 'super_admin' || c.owner_id === user.uid,
    }
  })

  const created = (await searchParams)?.chart_created
  const saved = canCreateChart ? savedChart(created, chartsWithMeta) : null

  const stats: RosterStats = {
    total: charts.length,
    inActiveBuild: chartsWithMeta.filter(isPreparing).length,
    consumedToday,
    predictionsOverdue: 0,
  }

  return (
    <div className={`relative min-h-full overflow-hidden ${styles.folio}`} data-testid="dashboard-root" data-role={role}>
      <div className="j1-container">
        <header className={styles.heading}>
          <PageTitle name="charts"/>
          {canCreateChart && (
            <Link id="dashboard-new-chart" href="/clients/new" aria-label="Nava Jātaka (new chart)" className="j1-btn j1-btn-secondary" data-testid="new-client-link">
              <span aria-hidden="true" className="leading-none">+</span>
              <PageTitle name="new" as="span" compact/>
            </Link>
          )}
        </header>
        {created !== undefined && <ChartCreatedToast key={saved?.id} chart={saved} />}
        <Suspense>
          <ClientRoster snapshot={crypto.randomUUID()} accountId={user.uid} charts={chartsWithMeta} stats={stats} canCreateChart={canCreateChart} />
        </Suspense>
      </div>
    </div>
  )
}
