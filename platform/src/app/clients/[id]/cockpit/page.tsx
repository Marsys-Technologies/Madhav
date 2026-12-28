import { redirect } from 'next/navigation'
import { resolveChartPageAccess } from '@/lib/auth/chart-page-guard'

/** Preserve saved chart links without changing their action scope or access. */
export default async function ChartCockpitLink({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const access = await resolveChartPageAccess(id)
  if (!access) redirect('/login')
  if (!access.canBuild) redirect(`/clients/${id}`)
  redirect(`/clients/${id}/nirmana?advanced=1`)
}
