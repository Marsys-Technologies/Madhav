'use client'

import { PortalRecovery } from '@/components/shared/PortalRecovery'

interface Props {
  title: string
  error: Error
  reset: () => void
}

export function SharedConsumeError({ title, reset }: Props) {
  return <PortalRecovery title={title} message="The conversation could not be loaded. Try again or return to your charts." retry={reset} />
}
