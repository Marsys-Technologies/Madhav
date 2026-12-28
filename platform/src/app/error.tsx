'use client'

import { PortalRecovery } from '@/components/shared/PortalRecovery'

export default function GlobalError({
  unstable_retry, reset,
}: {
  error: Error & { digest?: string }
  unstable_retry?: () => void
  reset?: () => void
}) {
  return (
    <PortalRecovery
      title="Page unavailable"
      message="This page could not be loaded. Try again or return to Madhav."
      retry={unstable_retry ?? reset}
      returnTo="/"
      returnLabel="Go to home"
    />
  )
}
