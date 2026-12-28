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
      title="Chart preparation unavailable"
      message="The build workspace could not be loaded. Try again in a moment."
      retry={unstable_retry ?? reset}
    />
  )
}
