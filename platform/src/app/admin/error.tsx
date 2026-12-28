'use client'

import { PortalRecovery } from '@/components/shared/PortalRecovery'

export default function AdminError({
  unstable_retry, reset,
}: {
  error: Error & { digest?: string }
  unstable_retry?: () => void
  reset?: () => void
}) {
  return (
    <PortalRecovery
      title="Administration unavailable"
      message="The admin panel could not be loaded. Try again in a moment."
      retry={unstable_retry ?? reset}
    />
  )
}
