'use client'

import { SharedConsumeError } from '@/components/consume/SharedConsumeError'

export default function ConversationError({ error, unstable_retry }: {
  error: Error & { digest?: string }
  unstable_retry: () => void
}) {
  return <SharedConsumeError title="Conversation unavailable" error={error} reset={unstable_retry} />
}
