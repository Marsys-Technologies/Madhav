'use client'

import { useCallback, useState } from 'react'
import { motion } from 'framer-motion'
import { toast } from 'sonner'
import { DUR } from './motion'
import { CockpitHeader } from './CockpitHeader'
import { TabBar } from './TabBar'
import { DataAssetsView } from './DataAssetsView'
import { WorkflowView } from './WorkflowView'
import { AgentsView } from './AgentsView'
import { ClearConfirmModal } from './ClearConfirmModal'
import { useChartContext } from '@/hooks/useChartContext'
import { useActiveRun, type ActiveRunAsset } from '@/hooks/useActiveRun'

const EMPTY_ACTIVE_RUN_ASSETS: ActiveRunAsset[] = []
const EMPTY_STRINGS: string[] = []
import type { AssetWithState } from './LiveDependencyGraph'
import { BuildActionButton } from './BuildActionButton'
import { RefreshIconButton } from './RefreshIconButton'
import { phaseDisplayLabel } from './buildStage'

type Tab = 'data' | 'workflow' | 'agents'

interface ClearPreview {
  tables: { table: string; rows: number; error?: string }[]
  total_rows: number
  affected_assets: string[]
  not_clearable_assets?: { id: string; label: string }[]
  downstream_stale_assets: string[]
  downstream_stale_assets_labeled?: { id: string; label: string; layer?: string; sanskrit_name?: string }[]
  assets_clearable?: { id: string; label: string; rows: number }[]
  assets_reset_only?: { id: string; label: string }[]
  scope_label?: string | null
  preview_hash: string
  requires_typed_confirmation?: string
  layer_summary?: { layer: string; rows: number; asset_count: number }[]
}

interface ChartMeta {
  subject_name: string | null
  birth_date: string | null
  birth_time?: string | null
  birth_place: string | null
}

interface Props {
  chartId: string
  initialChartMeta?: ChartMeta | null
  canControlRun?: boolean
  variant?: 'cockpit' | 'preparation'
}

export function CockpitShell({ chartId, initialChartMeta, canControlRun = false, variant = 'cockpit' }: Props) {
  const preparation = variant === 'preparation'
  const [activeTab, setActiveTab] = useState<Tab>('data')
  const { chartName, birthDate, birthTime, birthPlace } = useChartContext(chartId, initialChartMeta)

  // Asset state summary — populated by DataAssetsView via onAssetsReady (merged state list)
  const [assetStates, setAssetStates] = useState<AssetWithState[]>([])

  // Single useActiveRun instance — lifted from CockpitHeader and DataAssetsView.
  // Previously both components had their own 5s polling loop to the same endpoint.
  const {
    run: activeRun,
    assets: activeRunAssets = EMPTY_ACTIVE_RUN_ASSETS,
    preparationIncomplete,
    preparationRetryAssets = EMPTY_STRINGS,
    refresh: refreshRun,
  } = useActiveRun(chartId, { preparation })
  const isBuilding = activeRun !== null

  // Global clear modal state — clearModalOpen lets us show the modal immediately
  // (with isLoading skeleton) while clearPreview is still being fetched.
  const [clearModalOpen, setClearModalOpen] = useState(false)
  const [clearPreview, setClearPreview] = useState<ClearPreview | null>(null)
  const [clearLoading, setClearLoading] = useState(false)

  // Whether the clear is part of a Rebuild flow (chains a build POST after clear)
  const [rebuildMode, setRebuildMode] = useState(false)

  // C3: Incrementing this key triggers DataAssetsView to re-fetch live data via count_sql.
  const [refreshKey, setRefreshKey] = useState(0)

  // handleAssetsReady: receives the merged (assets + stats + SSE overlay) list from
  // DataAssetsView. Used for error badge count (Task 7) and header label logic.
  const handleAssetsReady = useCallback((assets: AssetWithState[]) => {
    setAssetStates(assets)
  }, [])

  // Open the modal immediately, then fetch preview async (loading skeleton while waiting).
  // Also fire a live stats refresh so the tracker and dialog show the same counts.
  const openGlobalClearModal = useCallback(async (isRebuild = false) => {
    setClearModalOpen(true)
    setClearPreview(null)
    setClearLoading(true)
    setRebuildMode(isRebuild)
    setRefreshKey(k => k + 1)  // sync stats tracker to live counts before user confirms
    try {
      const r = await fetch('/api/cockpit/clear', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chart_id: chartId, scope: 'global', scope_target: null }),
      })
      const body = await r.json()
      if (!r.ok) throw new Error(body.error ?? 'Failed to fetch clear preview')
      setClearPreview(body.preview)
    } catch (e) {
      toast.error((e as Error).message)
      setClearModalOpen(false)
    } finally {
      setClearLoading(false)
    }
  }, [chartId])

  const handleGlobalClear = useCallback(() => {
    openGlobalClearModal(false)
  }, [openGlobalClearModal])

  const handleGlobalRebuild = useCallback(() => {
    openGlobalClearModal(true)
  }, [openGlobalClearModal])

  // Called by ClearConfirmModal after a successful clear — chains a build POST when rebuildMode is set
  const handleAfterClear = useCallback(async () => {
    if (!rebuildMode) return
    setRebuildMode(false)
    const r = await fetch('/api/cockpit/runs', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chart_id: chartId, scope: 'global', scope_target: null, action: 'rebuild' }),
    })
    const body = await r.json()
    if (!r.ok) throw new Error(body.error ?? 'Failed to start build after clear')
  }, [rebuildMode, chartId])

  // C4: post-clear fast refresh key (distinct from refreshKey / manual Refresh).
  // The execute route sets rows_written=0 in asset_throughput, so the stats route's
  // rows_written shortcut immediately returns 0 without running COUNT(*) queries.
  // DataAssetsView uses this key to call refetchStats() (not refetchLive) — <2s to 0.
  const [clearKey, setClearKey] = useState(0)

  const handleClearSuccess = useCallback(() => {
    setClearModalOpen(false)
    setClearPreview(null)
    setClearKey(k => k + 1)  // C4: fast shortcut path, not live count_sql
  }, [])

  const handleClearClose = useCallback(() => {
    setClearModalOpen(false)
    setClearPreview(null)
    setRebuildMode(false)
  }, [])

  const [proMode, setProMode] = useState(false)

  // Used by the manual Refresh button — bypasses the rows_written cache for accurate counts.
  const handleRefreshed = useCallback(() => setRefreshKey(k => k + 1), [])

  // Error badge count — derived from the merged state list that DataAssetsView
  // reports via onAssetsReady. No extra polling needed.
  //
  // Packet B1 (review B1_review_20260926T182200Z.md C-2a): THIS is the mechanism —
  // CockpitHeader has no filter of its own; it only renders the `errorCount` PROP
  // computed here. `a.state` traces back to the server's deriveState() (via
  // stats/route.ts -> DataAssetsView's merged list), so a dependent blocked by an
  // upstream failure (disposition='blocked_dependency') reads 'blocked' here, not
  // 'error' — it is correctly excluded from this count already, with no change
  // needed in this file or in CockpitHeader.tsx.
  const errorCount = assetStates.filter(a => a.state === 'error' || a.state === 'service_down').length

  // The chart identity + telemetry + actions, compact — rides at the top of the
  // scrolling ledger column (no full-width header card; graph gets the height).
  const preparationAssets = assetStates.filter(asset =>
    asset.scope === 'per_chart' && asset.has_writer &&
    (asset.layer === 'ganita' || asset.layer === 'bodha'),
  )
  const stalePreparation = preparationAssets.filter(asset => asset.state === 'stale' || asset.build_state_stale)
  const needsRetry = preparationRetryAssets.length > 0 || preparationAssets.some(asset => asset.state === 'error')
  const resumePreparation = preparationIncomplete || needsRetry || stalePreparation.length > 0 ||
    (preparationAssets.some(asset => asset.state !== 'dormant') &&
      preparationAssets.some(asset => asset.state !== 'lit'))
  const buildingAssetIds = activeRunAssets
    .filter(asset => asset.state === 'building')
    .map(asset => asset.asset_id)
  const effectiveBuildingIds = buildingAssetIds.length > 0
    ? buildingAssetIds
    : activeRun?.current_asset_id && !activeRunAssets.some(a => a.asset_id === activeRun.current_asset_id)
      ? [activeRun.current_asset_id]
      : []
  const activeAssetNames = effectiveBuildingIds
    .map(id => {
      const englishName = assetStates.find(asset => asset.asset_id === id)?.english_name
      if (!englishName) return null
      const ra = activeRunAssets.find(asset => asset.asset_id === id)
      if (ra?.phase === 'writing' && ra.substep_index != null && ra.substep_total != null && ra.substep_total > 1) {
        return `${englishName} (Writing ${ra.substep_index}/${ra.substep_total})`
      }
      const phaseLabel = ra?.phase && ra.phase !== 'queued' ? phaseDisplayLabel(ra.phase) : null
      return phaseLabel ? `${englishName} (${phaseLabel})` : englishName
    })
    .filter((name): name is string => Boolean(name))
  const completedAssets = activeRunAssets.filter(asset => asset.state === 'complete').length
  const preparationProgress = activeRun
    ? activeRun.state === 'paused' ? 'Paused' : activeRun.state === 'planned' ? 'Starting worker'
      : [
          `${completedAssets} of ${activeRun.plan.length} assets complete`,
          activeAssetNames.length > 0 ? activeAssetNames.join(', ') : null,
        ].filter(Boolean).join(' · ')
    : needsRetry ? 'Preparation needs a retry'
      : stalePreparation.some(asset => asset.layer === 'ganita') ? 'Gaṇita needs a refresh'
      : stalePreparation.length > 0 ? 'Bodha needs a refresh'
      : preparationIncomplete ? 'Preparation needs a refresh' : null
  const headerEl = preparation ? (
    <div className="preparation-toolbar">
      <div>
        <strong>{chartName ?? 'Chart'}</strong>
        <p className="j1-note" role="status">{preparationProgress ?? 'Live chart preparation'}</p>
      </div>
      <div className="preparation-actions">
        {(activeRun ? canControlRun : preparationAssets.length > 0) && <BuildActionButton
          chartId={chartId} scope="asset_set" scopeTarget={preparationAssets.map(a => a.asset_id).join(',')}
          stats={{ total: preparationAssets.length, dormant: preparationAssets.filter(a => a.state === 'dormant').length,
            stale: preparationAssets.filter(a => a.state === 'stale').length, active_run_id: activeRun?.id ?? null,
            is_paused: activeRun?.state === 'paused' }}
          assets={assetStates} preparation labelSuffix=" through Bodha" resumeMissing={resumePreparation} allowFullRebuild
          onRunStarted={() => { refreshRun(); handleRefreshed() }} onRunStateChange={refreshRun}
        />}
        <RefreshIconButton chartId={chartId} scope="global" size={32} onRefreshed={handleRefreshed} textLabel />
      </div>
    </div>
  ) : (
    <CockpitHeader
      variant="inline"
      chartId={chartId}
      chartName={chartName}
      birthDate={birthDate}
      birthTime={birthTime}
      birthPlace={birthPlace}
      assets={assetStates}
      activeRun={activeRun}
      isBuilding={isBuilding}
      errorCount={errorCount}
      proMode={proMode}
      onProModeToggle={() => setProMode(p => !p)}
      onGlobalClear={clearLoading ? undefined : handleGlobalClear}
      onGlobalRebuild={clearLoading ? undefined : handleGlobalRebuild}
      onRefreshed={handleRefreshed}
      onRunRefresh={refreshRun}
    />
  )

  return (
    <div
      className={`marsys-cockpit${preparation ? ' chart-preparation' : ''}`}
      style={{
        background: 'var(--black)',
        height: preparation ? 'auto' : '100%',
        display: 'flex',
        flexDirection: 'column',
        color: 'var(--on-dark)',
        padding: preparation ? 0 : '8px 16px 16px',
        boxSizing: 'border-box',
        overflow: preparation ? 'visible' : 'hidden',
      }}
    >
      {/* Cockpit-wide a11y + micro-interaction unifiers (component-scoped so they
          load reliably in dev; mirrored in globals.css for production builds). */}
      <style>{`
        .marsys-cockpit button:focus-visible { outline: 1px solid var(--gold-core); outline-offset: 2px; border-radius: 4px; }
        .marsys-cockpit [data-icon-btn] { transition: transform 0.15s ease, color 0.15s, background 0.15s; }
        .marsys-cockpit [data-icon-btn]:hover { transform: translateY(-1px); }
        @media (prefers-reduced-motion: reduce) { .marsys-cockpit [data-icon-btn]:hover { transform: none; } }
      `}</style>
      {/* Pro-only tab switcher — the lone "Data assets" tab is dropped in normal mode */}
      {!preparation && proMode && (
        <div style={{ marginBottom: '4px', flexShrink: 0 }}>
          <TabBar activeTab={activeTab} onTabChange={setActiveTab} proMode={proMode} />
        </div>
      )}
      {activeTab === 'data' && (
        <motion.div
          key="tab-data"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: DUR.micro }}
          style={{ flex: 1, minHeight: 0, overflow: preparation ? 'visible' : 'hidden', display: 'flex', flexDirection: 'column' }}
        >
          <DataAssetsView
            chartId={chartId}
            onAssetsReady={handleAssetsReady}
            header={headerEl}
            refreshKey={refreshKey}
            clearKey={clearKey}
            activeRun={activeRun}
            activeRunAssets={activeRunAssets}
            preparationRetryAssets={preparationRetryAssets}
            refreshRun={refreshRun}
            variant={variant}
          />
        </motion.div>
      )}
      {activeTab === 'workflow' && proMode && (
        <motion.div key="tab-workflow" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: DUR.micro }} style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          {headerEl}
          <WorkflowView chartId={chartId} />
        </motion.div>
      )}
      {activeTab === 'agents' && proMode && (
        <motion.div key="tab-agents" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: DUR.micro }} style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          {headerEl}
          <AgentsView chartId={chartId} />
        </motion.div>
      )}

      {clearModalOpen && (
        <ClearConfirmModal
          chartId={chartId}
          scope="global"
          scopeTarget={null}
          preview={clearPreview}
          isLoading={clearLoading}
          onClose={handleClearClose}
          onSuccess={handleClearSuccess}
          onAfterClear={handleAfterClear}
        />
      )}
    </div>
  )
}
