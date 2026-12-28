'use client'

import { PortalRecovery } from '@/components/shared/PortalRecovery'

export default function ShareError({
  unstable_retry, reset,
}: {
  error: Error & { digest?: string }
  unstable_retry?: () => void
  reset?: () => void
}) {
  return (
    <PortalRecovery
      title="Shared reading unavailable"
      message="The shared reading is temporarily unavailable."
      retry={unstable_retry ?? reset}
      returnTo="/"
      returnLabel="Go to home"
    />
  )
}
