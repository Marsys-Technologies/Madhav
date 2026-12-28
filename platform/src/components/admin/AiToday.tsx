import Link from 'next/link'
import { fetchBuildState } from '@/lib/build/dataSource'
import { parseUsageFilter, usageSummary } from '@/lib/metering/queries'
import { meteringEnabled } from '@/lib/metering/types'
import { getFlag } from '@/lib/config'
import { requireSuperAdminPage } from '@/lib/auth/super-admin-page-guard'

import { RefreshButton } from '@/components/build/RefreshButton'

export default async function AiToday() {
  // Guard INSIDE the page: this page shows GLOBAL spend (ownerId: null), and the
  // layout guard alone can be skipped by a crafted RSC request (SS N-373).
  await requireSuperAdminPage()
  const now = new Date()
  const startOfToday = new Date(now)
  startOfToday.setUTCHours(0, 0, 0, 0)
  const period = {
    from: startOfToday.toISOString(),
    // Both readers require the exclusive end to follow the start, even at midnight.
    to: new Date(Math.max(now.getTime(), startOfToday.getTime() + 1)).toISOString(),
  }
  const drilldown = new URLSearchParams({ scope: 'portal', ...period })
  let activity: Awaited<ReturnType<typeof usageSummary>> | null = null
  const feed = fetchBuildState().then(state => state?.generated_at ?? null).catch(() => null)
  if (meteringEnabled()) {
    try {
      const summary = new URLSearchParams({ view: 'summary', ...period })
      const filter = parseUsageFilter(new URL(`https://local.invalid/?${summary}`), { ownerId: null })
      activity = await usageSummary(filter, { ownerId: null })
    } catch { /* A failed data source is not a zero. */ }
  }
  const generatedAt = await feed
  const calls = activity ? Number(activity.transport_attempts) : null
  const complete = activity && calls ? Math.round(Number(activity.complete_usage) / calls * 100) : null
  const failures = activity ? Number(activity.transport_failed) : null
  const validationCalls = activity ? Number(activity.validation_attempts) : null
  return (
    <section className="j5-panel space-y-3" id="ai-today" aria-labelledby="daily-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="daily-title">AI today · Portal</h2>
        <RefreshButton />
      </div>
      <p className="j1-note">From midnight to {period.to.slice(11, 19)} UTC · {period.from.slice(0, 10)}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Link href={`/admin/activity?${drilldown}`} className="j5-panel">
          Calls today · UTC
          <strong className="block text-2xl">{calls == null ? 'Not reported' : calls.toLocaleString('en-IN')}</strong>
          {validationCalls !== null && validationCalls > 0 && <span>Includes {validationCalls} automated checks</span>}
        </Link>
        <Link href={`/admin/analytics?${drilldown}`} className="j5-panel">
          Call health
          <strong className="block text-xl">{failures == null ? 'Not reported' : failures === 0 ? 'No failed calls' : `${failures} failed`}</strong>
        </Link>
        <Link href={`/admin/analytics?${drilldown}`} className="j5-panel">
          Usage evidence
          <strong className="block text-xl">{calls === 0 ? 'No calls' : complete == null ? 'Not reported' : `${complete}% complete`}</strong>
        </Link>
      </div>
      <div className="j6-links">
        <Link href="/admin/activity?scope=mine">My activity in Operations</Link>
        {getFlag('AI_CONSOLE_BYOK') && <Link href="/ai-console">AI Console</Link>}
      </div>
      <p className="j1-note">{generatedAt ? `Build status updated ${generatedAt}` : 'Build status feed delayed.'}</p>
    </section>
  )
}
