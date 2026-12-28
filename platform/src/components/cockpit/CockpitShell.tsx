'use client'

import { useState, useCallback } from 'react'
import { BuildControlsBar } from './BuildControlsBar'
interface BuildMeta {
  build_id: string
  status: string
  created_at: string
}

interface Props {
  canStop?: boolean
  chartId: string
  chartName: string
  birthDate: string
  birthTime: string
  birthPlace: string
  latestBuild: BuildMeta | null
  /** True only when the latest-run lookup failed, rather than returning no row. */
  latestBuildUnavailable?: boolean
}

function StatusPill({ status }: { status: string | undefined }) {
  const map: Record<string, { label: string; cls: string }> = {
    unavailable: { label: 'UNAVAILABLE', cls: 'bg-[#c8842a]/10 text-[var(--warning)]' },
    planned:   { label: 'PLANNED',   cls: 'bg-[#d4a648]/10 text-[#d4a648]' },
    paused:    { label: 'PAUSED',    cls: 'bg-[#c8842a]/10 text-[var(--warning)]' },
    completed: { label: 'COMPLETE',  cls: 'bg-[#4a8c5c]/10 text-[var(--success)]' },
    stopped:   { label: 'STOPPED',   cls: 'bg-[#5a5550]/10 text-[var(--folio-muted)]' },
    pending:   { label: 'PENDING',   cls: 'bg-[#d4a648]/10 text-[#d4a648]' },
    queued:    { label: 'BUILDING',  cls: 'bg-[#d4a648]/10 text-[#d4a648] animate-pulse' },
    running:   { label: 'BUILDING',  cls: 'bg-[#d4a648]/10 text-[#d4a648] animate-pulse' },
    success:   { label: 'COMPLETE',  cls: 'bg-[#4a8c5c]/10 text-[var(--success)]' },
    failed:    { label: 'FAILED',    cls: 'bg-[#9c3a2a]/10 text-[var(--danger)]' },
    partial:   { label: 'PARTIAL',   cls: 'bg-[#c8842a]/10 text-[var(--warning)]' },
    cancelled: { label: 'STOPPED',   cls: 'bg-[#5a5550]/10 text-[var(--folio-muted)]' },
  }
  const cfg = status ? (map[status] ?? { label: 'IDLE', cls: 'bg-[#1a1820] text-[var(--folio-muted)]' }) : { label: 'IDLE', cls: 'bg-[#1a1820] text-[var(--folio-muted)]' }
  return (
    <span className={`rounded-md px-2 py-0.5 text-xs font-mono font-semibold ${cfg.cls}`}>
      {cfg.label}
    </span>
  )
}

// ─── Build meta card ──────────────────────────────────────────────────────────

function BuildMetaCard({ build, unavailable = false }: { build: BuildMeta | null; unavailable?: boolean }) {
  if (unavailable) {
    return (
      <div role="status" className="rounded-lg border border-[var(--folio-divider)] bg-[var(--folio-panel)] p-4 text-[var(--folio-muted)] text-sm">
        Latest build status is temporarily unavailable. Refresh the page to try again.
      </div>
    )
  }
  if (!build) {
    return (
      <div className="rounded-lg border border-[var(--folio-divider)] bg-[var(--folio-panel)] p-4 text-[var(--folio-muted)] text-sm">
        No builds yet.
      </div>
    )
  }
  const created = build.created_at
    ? new Date(build.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
    : 'Not yet available'
  return (
    <div className="rounded-lg border border-[var(--folio-divider)] bg-[var(--folio-panel)] p-4 text-sm space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[var(--folio-muted)]">Build ID</span>
        <span className="font-mono text-[var(--folio-ink)] text-xs">{build.build_id.slice(0, 8)}…</span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[var(--folio-muted)]">Created</span>
        <span className="text-[var(--folio-ink)] text-xs">{created}</span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[var(--folio-muted)]">Status</span>
        <StatusPill status={build.status} />
      </div>
      <div role="group" aria-label="Ayanamsha count" className="flex items-center justify-between">
        <span className="text-[var(--folio-muted)]">Ayanamshas</span>
        <span className="text-[var(--folio-ink)] text-xs" title="This run does not record an ayanamsha count.">
          Unavailable
        </span>
      </div>
    </div>
  )
}

// ─── Main shell ───────────────────────────────────────────────────────────────

export function CockpitShell({ canStop = false, chartId, chartName, birthDate, birthTime, birthPlace, latestBuild, latestBuildUnavailable = false }: Props) {
  const serverSnapshotKey = JSON.stringify([
    chartId, latestBuildUnavailable, latestBuild?.build_id ?? null,
    latestBuild?.status ?? null, latestBuild?.created_at ?? null,
  ])
  const [runState, setRunState] = useState({
    snapshotKey: serverSnapshotKey, generation: 0, build: latestBuild, requestAcknowledged: false,
  })
  const sameSnapshot = runState.snapshotKey === serverSnapshotKey
  // Reconcile before children render; an equivalent parent render keeps local pending state.
  if (!sameSnapshot) {
    setRunState({ snapshotKey: serverSnapshotKey, generation: runState.generation + 1, build: latestBuild, requestAcknowledged: false })
  }
  const currentBuild = sameSnapshot ? runState.build : latestBuild
  const requestAcknowledged = sameSnapshot && runState.requestAcknowledged
  const buildStatusUnavailable = latestBuildUnavailable

  const handleBuildStart = useCallback((buildId?: string) => {
    if (buildId) {
      setRunState((prev) => {
        // Equal snapshot values after an intervening transition are a different request context.
        if (prev.snapshotKey !== serverSnapshotKey || prev.generation !== runState.generation) return prev
        // An ID acknowledges the request, but supplies no observed state or timestamp.
        return {
          ...prev, requestAcknowledged: true,
          build: prev.build?.build_id === buildId
            ? prev.build
            : { build_id: buildId, status: 'pending', created_at: '' },
        }
      })
    }
  }, [serverSnapshotKey, runState.generation])

  const active = ['planned', 'running', 'paused'].includes(currentBuild?.status ?? '')
  return (
    <section aria-label="Advanced builds" className="j5-panel space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2>{chartName}</h2>
          <p className="j1-note">{[birthDate, birthTime, birthPlace].filter(Boolean).join(' · ')}</p>
        </div>
        <StatusPill status={buildStatusUnavailable ? 'unavailable' : currentBuild?.status} />
      </header>
      <h3 className="font-semibold">Latest run</h3>
      <BuildMetaCard build={currentBuild} unavailable={buildStatusUnavailable} />
      {requestAcknowledged && <p role="status">Request accepted. Refresh the page for the current run status.</p>}
      {!buildStatusUnavailable && (active && !canStop
        ? <p className="j1-note">Only an administrator can stop this run.</p>
        : <>
          <p className="j1-note">These actions cover all eligible assets for this chart, including layers beyond Bodha. Rebuild All repeats completed work and may incur costs. It does not clear data first.</p>
          <BuildControlsBar key={serverSnapshotKey} chartId={chartId} buildId={currentBuild?.build_id}
            buildStatus={currentBuild?.status} onBuildStart={handleBuildStart} />
        </>)}
    </section>
  )
}
