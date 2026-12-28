import Link from 'next/link'
import { BuildsTable } from './BuildsTable'
import { fetchActiveBuilds, fetchRecentBuilds } from '@/lib/build/trackerPageData'
import { getServerUserWithProfile } from '@/lib/auth/access-control'
import { redirect } from 'next/navigation'
import { readLatestRuns } from '@/lib/admin/operations'
import styles from './tracker.module.css'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Build Runs · Madhav' }

export default async function TrackerPage({ searchParams }: { searchParams?: Promise<{ view?: string }> }) {
  const ctx = await getServerUserWithProfile()
  if (!ctx || ctx.profile.role !== 'super_admin') redirect('/admin')
  const latest = (await searchParams)?.view === 'latest'
  const [active, recent] = latest ? [null, null] : await Promise.all([fetchActiveBuilds(), fetchRecentBuilds()])
  const records = latest ? await readLatestRuns() : null
  return (
    <div className={styles.tracker}>
      <header>
        <h1>Build Runs</h1>
        <p>Across all charts · UTC. Asset counts measure completed work. Check readiness in Chart Preparation.</p>
        <nav className="j6-links" aria-label="Build history">
          <Link href="/admin/tracker" aria-current={!latest ? 'page' : undefined}>Active and recent</Link>
          <Link href="/admin/tracker?view=latest" aria-current={latest ? 'page' : undefined}>Latest 50</Link>
          <a href={latest ? '/admin/tracker?view=latest' : '/admin/tracker'}>Refresh runs</a>
        </nav>
      </header>
      {latest ? <BuildsTable key="latest" builds={records} title="Latest 50 runs by creation time" /> : <>
        <p>Up to 20 planned, running or paused builds and 30 completed, failed or stopped builds from the past 24 hours.</p>
        <BuildsTable key="active" builds={active} title="Active Builds" />
        <BuildsTable key="recent" builds={recent} title="Finished in the last 24 hours" />
      </>}
      <p>Run records cover each chart as a whole. Per-ayanamsha history is unavailable.</p>
    </div>
  )
}
