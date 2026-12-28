
import { redirect } from 'next/navigation'
import { BtrWorkspace } from '@/components/btr/BtrWorkspace'
import { getServerUserWithProfile } from '@/lib/auth/access-control'
import { listSources } from '@/lib/btr/server'
import { chartIdSchema } from '@/lib/btr/contract'

export default async function Page({ searchParams }: {
  searchParams: Promise<{ chart?: string | string[] }>
}) {
  const auth = await getServerUserWithProfile()
  if (!auth || auth.profile.status !== 'active') redirect('/login')
  if (process.env.BTR_DISABLED === 'true') {
    return <div className="j1-container"><h1>Birth Time Rectification</h1><p>Comparison is temporarily unavailable.</p></div>
  }
  const rows = await listSources({ uid: auth.user.uid, role: auth.profile.role })
  const requested = chartIdSchema.safeParse((await searchParams).chart)
  return <BtrWorkspace key={auth.user.uid} charts={rows}
    initialChart={requested.success && rows.some(row => row.id === requested.data) ? requested.data : ''} />
}
