'use client'

import { PortalRecovery } from '@/components/shared/PortalRecovery'

export default function BuildError({
  unstable_retry, reset,
}: {
  error: Error & { digest?: string }
  unstable_retry?: () => void
  reset?: () => void
}) {
  return (
    <PortalRecovery
      title="System cockpit unavailable"
      message="The latest system details could not be loaded. Try again or return to Administration."
      retry={unstable_retry ?? reset}
      returnTo="/admin"
      returnLabel="Back to Administration"
    />
  )
}
