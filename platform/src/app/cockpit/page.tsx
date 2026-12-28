import { redirect } from 'next/navigation'
import { requireSuperAdminPage } from '@/lib/auth/super-admin-page-guard'

export default async function BuildCockpitPage() {
  await requireSuperAdminPage()
  redirect('/admin#ai-today')
}
