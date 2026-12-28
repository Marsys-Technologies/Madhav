'use client'

import { PortalRecovery } from '@/components/shared/PortalRecovery'

export default function ClientError({
  unstable_retry, reset,
}: {
  error: Error & { digest?: string }
  unstable_retry?: () => void
  reset?: () => void
}) {
  return (
    <PortalRecovery
      title="Chart workspace unavailable"
      message="The chart workspace could not be loaded."
      retry={unstable_retry ?? reset}
    />
  )
}
