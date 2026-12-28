import Link from 'next/link'
import { BRAHMA_LEXICON } from '@/lib/brahma/lexicon'
import { readinessDisplay } from '@/lib/build/readiness/presentation'
import type { ChartReadiness, LayerPipState } from '@/lib/build/readiness/types'
import { formatDate } from '@/lib/utils/date'

const PIP_TEXT: Record<LayerPipState, string> = {
  lit: 'built',
  building: 'building',
  amber: 'needs attention',
  dim: 'not built',
}

export function ChartReadinessBand({
  readiness,
  chartId,
  canBuild,
}: {
  readiness: ChartReadiness
  chartId?: string
  canBuild?: boolean
}) {
  const { status, progress, scope, attempt, needsReview, summary } = readinessDisplay(readiness)
  const issue = readiness.state === 'needs-rebuild'
    ? 'A build could not start.'
    : readiness.state === 'failed' && readiness.latestAttemptState === 'completed'
      ? 'Earlier work remains incomplete.'
      : needsReview && !scope && readiness.state !== 'failed' && readiness.preparationDataUnavailable && !readiness.activeRunId
        ? 'Preparation data needs a refresh.'
        : null
  return (
    <section
      aria-labelledby="jw-readiness-heading"
      className="grid gap-2 border-y border-[var(--folio-divider)] py-2 text-sm text-[var(--folio-muted)]"
      data-testid="chart-readiness-band"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id="jw-readiness-heading" className="font-medium tabular-nums text-[var(--folio-ink)]">
          {progress ?? 'Chart preparation'}
        </h3>
        <span className={needsReview ? 'text-[var(--folio-attention)]' : 'text-[var(--folio-action)]'}>
          {status}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Chart preparation"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={readiness.percent}
        aria-valuetext={summary}
        className="h-1 overflow-hidden rounded-full bg-[var(--folio-selected)] forced-colors:border forced-colors:border-[CanvasText]"
      >
        <div className="h-full bg-[var(--folio-action)] forced-colors:bg-[Highlight]" style={{ width: `${readiness.percent}%` }} />
      </div>
      {(attempt || issue || scope) && (
        <p>{[attempt && `${attempt}.`, issue, scope && `${scope}.`].filter(Boolean).join(' ')}</p>
      )}
      {readiness.refreshWarning && (
        <p role="status" className="text-[var(--folio-attention)]">{readiness.refreshWarning}</p>
      )}
      {needsReview && !canBuild && <p>Ask the chart owner or an administrator for help.</p>}
      <div className="flex flex-wrap items-start justify-between gap-x-3">
        {readiness.layerPips.length > 0 && (
          <details className="min-w-0 open:w-full">
            <summary className="min-h-11 cursor-pointer content-center rounded-sm text-[var(--folio-action)] focus-visible:outline-2 focus-visible:outline-[var(--folio-focus)]">
              Layer details
            </summary>
            <ol className="grid gap-1" aria-label="Layers">
              {readiness.layerPips.map((pip) => {
                const name = BRAHMA_LEXICON[pip.layer].sanskrit
                const text = pip.layer === 'brahmagyan' && readiness.completedLayerCount === 0
                  ? 'shared foundation, not counted yet' : PIP_TEXT[pip.state]
                return (
                  <li
                    key={pip.layer}
                    aria-label={`${name}: ${text}`}
                    className="flex flex-wrap justify-between gap-x-2 border-b border-[var(--folio-divider)] py-1"
                  >
                    <span>{name}</span>
                    <span className={pip.state === 'amber' ? 'text-[var(--folio-attention)]' : undefined}>{text}</span>
                  </li>
                )
              })}
            </ol>
            {readiness.lastActivity && <p className="mt-2">Last built {formatDate(readiness.lastActivity)}</p>}
          </details>
        )}
        {needsReview && canBuild && chartId && (
          <Link
            href={`/clients/${chartId}/nirmana`}
            className="inline-flex min-h-11 items-center text-[var(--folio-action)] underline underline-offset-4"
          >
            View preparation details
          </Link>
        )}
      </div>
    </section>
  )
}
