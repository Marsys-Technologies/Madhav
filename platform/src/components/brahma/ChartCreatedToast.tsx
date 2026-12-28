'use client'

import { useLayoutEffect, useState } from 'react'
import type { Chart } from '@/lib/db/types'
import { EXIT, HOME } from '@/lib/roster/return'

/** Drop the entire handoff. Never copy filters, names, identifiers or hashes
 * into the replacement entry. Native replaceState preserves the roster view. */
function clearHandoff() {
  const { pathname, search, hash } = window.location
  if ((pathname === '/dashboard' || pathname === '/dashboard/') && (search || hash)) {
    window.history.replaceState(null, '', '/dashboard')
  }
}

/** A saved chart can be an existing record. The server resolves the target
 * from the operator's current roster, including when the link is bookmarked. */
export function ChartCreatedToast({ chart }: { chart: Pick<Chart, 'id' | 'name'> | null }) {
  const [dismissed, setDismissed] = useState(false)

  useLayoutEffect(() => {
    clearHandoff()
    if (!chart) return
    const hide = () => setDismissed(true)
    window.addEventListener(HOME, hide)
    window.addEventListener(EXIT, hide)
    window.addEventListener('pagehide', hide)
    return () => {
      window.removeEventListener(HOME, hide)
      window.removeEventListener(EXIT, hide)
      window.removeEventListener('pagehide', hide)
    }
  }, [chart])

  if (!chart || dismissed) return null

  function dismiss() {
    clearHandoff()
    setDismissed(true)
    document.getElementById('dashboard-new-chart')?.focus()
  }

  return (
    <div
      data-testid="chart-created-toast"
      className="mb-4 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-xl border border-[var(--folio-divider)] bg-[var(--folio-panel)] px-3 py-2 text-[var(--folio-ink)]"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4">
        <p role="status" aria-atomic="true" className="min-w-0 [overflow-wrap:anywhere]">
          <span className="text-sm text-[var(--folio-muted)]">Saved chart</span>{' '}
          <strong>{chart.name}</strong>
        </p>
        <a
          href={`/clients/${chart.id}/nirmana`}
          className="inline-flex min-h-11 min-w-0 items-center text-[var(--folio-action)] underline underline-offset-4 [overflow-wrap:anywhere]"
        >
          Open chart preparation
        </a>
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss saved chart notice"
        className="inline-flex size-11 items-center justify-center rounded-md text-[var(--folio-action)] hover:bg-[var(--folio-selected)]"
      >
        <svg className="size-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  )
}
