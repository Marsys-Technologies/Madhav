import { cn } from '@/lib/utils'
import type { ChartReadiness } from '@/lib/build/readiness/types'
import { readinessDisplay } from '@/lib/build/readiness/presentation'

export { readinessSummary } from '@/lib/build/readiness/presentation'

/** One short, read-only summary for both directory layouts. Colour reflects
 * earned progress. An unresolved issue never turns completed work red. */
export function DirectoryReadiness({
  readiness,
  chartName,
  compact = false,
}: {
  readiness: ChartReadiness
  chartName: string
  compact?: boolean
}) {
  const { progress, status, scope, attempt, note, needsReview, summary } = readinessDisplay(readiness)
  return (
    <div className={cn('grid min-w-0 gap-1 text-sm leading-snug', !compact && 'mt-3')}>
      {progress && <span className="font-medium tabular-nums text-[var(--folio-ink)]">{progress}</span>}
      <div
        role="progressbar"
        aria-label={`${chartName} readiness: ${status}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={readiness.percent}
        aria-valuetext={summary}
        className="relative h-1.5 w-full overflow-hidden rounded-full border border-[var(--folio-divider)] bg-[var(--folio-selected)] forced-colors:border-[CanvasText]"
      >
        <div
          className="h-full bg-[var(--folio-action)] transition-[width] motion-reduce:transition-none forced-colors:bg-[Highlight]"
          style={{ width: `${readiness.percent}%` }}
        />
      </div>
      <p className={needsReview ? 'text-[var(--folio-attention)]' : 'text-[var(--folio-muted)]'}>
        {[status, scope].filter(Boolean).join(' · ')}
      </p>
      {(attempt || note) && (
        <p className="text-[var(--folio-muted)]">{[attempt, note].filter(Boolean).join(' · ')}</p>
      )}
    </div>
  )
}
