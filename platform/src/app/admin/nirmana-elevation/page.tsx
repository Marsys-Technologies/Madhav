import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getServerUserWithProfile } from '@/lib/auth/access-control'
import { loadProgrammeArchive } from '@/lib/nirmana-elevation/archive'
import { ProgrammeArchive } from '@/components/nirmana-elevation/ProgrammeArchive'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Nirmāṇa archive — MARSYS-JIS Admin',
}

export default async function NirmanaElevationPage() {
  // A server component may execute concurrently with its parent layout.
  const ctx = await getServerUserWithProfile()
  if (!ctx || ctx.profile.status !== 'active') redirect('/login')
  if (ctx.profile.role !== 'super_admin') redirect('/dashboard')
  const report = await loadProgrammeArchive().catch(() => null)
  return <ProgrammeArchive report={report} />
}
