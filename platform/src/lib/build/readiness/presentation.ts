import { BRAHMA_LAYER_ORDER, BRAHMA_LEXICON } from '@/lib/brahma/lexicon'
import type { ChartReadiness } from './types'

const ATTEMPT: Record<NonNullable<ChartReadiness['latestAttemptState']>, string> = {
  planned: 'Preparation queued',
  running: 'Preparation in progress',
  paused: 'Preparation paused',
  completed: 'Latest run completed',
  failed: 'Latest run failed',
  stopped: 'Latest run stopped',
}

/** Display only. Never infer a layer count, an entitlement or service availability. */
export function readinessDisplay(r: ChartReadiness) {
  const count = r.completedLayerCount
  const progress = count === undefined ? null : `${count} of ${BRAHMA_LAYER_ORDER.length} layers complete`
  const affected = r.layerPips.filter(p => p.state === 'amber').map(p => p.layer)
  const recalibration = !!r.activeRunId && r.activeRunBlocksReadings === false
  // A routine build can temporarily block readings without needing intervention.
  const preparing = r.state === 'building' || (!!r.activeRunId && !recalibration)
  const needsReview = r.state === 'failed' || r.state === 'needs-rebuild' || r.latestAttemptState === 'paused'
    || (!preparing && (!!r.preparationDataUnavailable || !!r.preparationRetryAssets?.length || affected.length > 0))
  const lastAttempt = r.latestAttemptState && ATTEMPT[r.latestAttemptState]
  const attempt = recalibration
    ? `Recalibration ${r.latestAttemptState === 'paused' ? 'paused' : r.latestAttemptState === 'planned' ? 'queued' : 'in progress'}`
    : lastAttempt ?? (r.activeRunId ? 'Preparation underway' : null)

  const names = (layers: typeof affected) => layers.map(layer => BRAHMA_LEXICON[layer].sanskrit).join(', ')
  const retry = affected.filter(layer => r.retryLayers?.includes(layer))
  const stale = affected.filter(layer => !retry.includes(layer) && r.staleLayers?.includes(layer))
  const other = affected.filter(layer => !retry.includes(layer) && !stale.includes(layer))
  const attention = [
    retry.length ? `Preparation needs a retry (${names(retry)})` : null,
    stale.length ? `${names(stale)} ${stale.length === 1 ? 'needs' : 'need'} refresh` : null,
    other.length ? `${names(other)} ${other.length === 1 ? 'needs' : 'need'} attention` : null,
  ].filter(Boolean).join(' · ') || null
  const status = r.state === 'failed' ? attention ?? 'Preparation needs attention' : r.label
  const scope = r.state === 'failed' ? null : attention
  const blocked = r.activeRunBlocksReadings === true || r.preparationDataUnavailable === true
  const note = blocked
    ? 'New readings paused'
    : r.refreshWarning
      ? 'Previous chart still in use'
      : recalibration
        ? 'Recalibration does not pause readings'
        : null

  const summary = [progress, status, scope, attempt, note].filter(Boolean).join(' · ')
  return { progress, status, scope, attempt, note, needsReview, summary }
}

export function readinessSummary(r: ChartReadiness) {
  return readinessDisplay(r).summary
}

export function consultationNote(r: ChartReadiness | null): string {
  if (!r) return 'Preparation status is unknown. Check availability in Consultation.'
  if (r.preparationDataUnavailable || r.activeRunBlocksReadings) {
    return 'New readings are paused. You can still open Consultation.'
  }
  if (r.activeRunId && r.activeRunBlocksReadings === false) {
    return 'Recalibration does not pause readings. Availability depends on your question.'
  }
  return 'Availability depends on your question.'
}
