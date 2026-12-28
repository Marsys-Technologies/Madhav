/**
 * /clients/[id]/pratikruti — BA-P7B Portal Learning Loops
 *
 * Five learning loop surfaces for the native:
 *   Step 1  Ask-Cards (Loop C)      — adjudicate UNRESOLVED closed predictions
 *   Step 2  LEL Intake              — structured life-event entry → markdown append
 *   Step 3  Prashna Follow-ups (Loop B) — due follow-up asks from Q4 verdicts
 *   Step 4  Co-Sign Surface         — approve/revoke calibration snapshots
 *   Step 5  Resonance (QUARANTINED) — reading resonance capture (no path to weights)
 */

import { ChartNav } from '@/components/journey1/ChartNav'
import { PageTitle } from '@/components/journey1/Titles'
import { canAppendNativeEvent } from '@/lib/mimamsa/nativeLifeEventAppend'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import styles from '../folio.module.css'
import { resolveChartPageAccess } from '@/lib/auth/chart-page-guard'
import { PratikrutiClient } from './PratikrutiClient'

export default async function PratikrutiPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const access = await resolveChartPageAccess(id)
  if (!access) redirect('/login')
  if (access.permission === 'deny') redirect('/dashboard')
  const canWrite = access.permission === 'all'

  return (
    <div className={`j1-container ${styles.warmWorkspace} ${styles.learning}`}>
      <ChartNav chartId={id} canBuild={access.canBuild} active="followups" />
      <div className="mx-auto max-w-3xl space-y-6 py-5">
        <header>
          <PageTitle name="followups" />
          <p className="j1-note">{canWrite
            ? 'Answer due questions, record outcomes and review proposed calibration changes.'
            : 'Read-only access. Review the learning activity recorded for this chart.'}</p>
          <Link href={`/clients/${id}`} className="mt-2 inline-flex min-h-11 items-center text-sm underline">Back to chart</Link>
        </header>
        <PratikrutiClient key={id} chartId={id} canWrite={canWrite} canAppend={canWrite && canAppendNativeEvent(id)} />
      </div>
    </div>
  )
}
