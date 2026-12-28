'use client'

import { PortalRecovery } from '@/components/shared/PortalRecovery'

export default function PanchangError({
  unstable_retry, reset,
}: {
  error: Error & { digest?: string }
  unstable_retry?: () => void
  reset?: () => void
}) {
  return (
    <PortalRecovery
      title="Panchang unavailable"
      message="The almanac could not be loaded. Try again in a moment."
      retry={unstable_retry ?? reset}
    />
  )
}
