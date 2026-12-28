import Link from 'next/link'
import { NIRMANA_LAYER_NAMES } from '@/lib/nirmana-elevation/vocab'
import type { readProgrammeArchive } from '@/lib/nirmana-elevation/archive'

type Report = Awaited<ReturnType<typeof readProgrammeArchive>>

function stageName(id: string) {
  return NIRMANA_LAYER_NAMES[id as keyof typeof NIRMANA_LAYER_NAMES] ?? id.replaceAll('_', ' ').toLowerCase()
}

export function ProgrammeArchive({ report }: { report: Report | null }) {
  const archive = report?.archive
  const registry = report?.registry
  const panel = 'rounded-xl border border-brand-border bg-brand-surface p-4'
  const heading = 'font-serif text-xl font-medium text-brand-gold-cream'
  return <article className="space-y-5 py-5 text-sm text-brand-text-2 wrap-anywhere">
    <header className="space-y-2">
      <p className="text-xs font-semibold uppercase tracking-wider text-brand-gold-1">Read-only archive · Superseded 28 September 2026</p>
      <h1 className="font-serif text-3xl font-medium text-brand-gold-cream">Nirmāṇa programme history</h1>
      <p>Nirmāṇa ended with its final definition still marked frozen. Suvarṇa evaluates the earlier work afresh through Nikaṣa. The archive cannot establish current certification or completion.</p>
      <nav aria-label="Programme records" className="j6-links"><Link href="/admin/programme">Programme changes</Link><Link href="/admin/assets">Asset register</Link></nav>
    </header>
    {!archive ? <p role="status" className={panel}>{report
      ? 'The final archived definition is missing or could not be verified in this environment. Historical counts are unavailable.'
      : 'The archive could not be read. Historical counts are unavailable.'}</p> : <>
      <section className={panel} aria-labelledby="archived-assets">
        <h2 id="archived-assets" className={heading}>Historical freeze receipts</h2>
        <p className="mt-3 text-lg text-brand-text-1">{archive.freezes} distinct assets with receipts · {archive.assets} in the final definition</p>
        <p className="mt-1">Each asset appears once under its latest recorded freeze. A freeze records prior work and grants no successor credit.</p>
        <div className="mt-4 grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {archive.byLayer.map((layer) => <div key={layer.id} className="rounded-lg border border-brand-border bg-brand-bg p-3">
            <p>{layer.name}</p><p className="mt-1 text-lg font-medium text-brand-text-1">{layer.freezes} of {layer.assets}</p>
          </div>)}
        </div>
        <p className="mt-3">Final revision <code>{archive.revision}</code> · {archive.assets - archive.missingLabels.length} matching accepted labels</p>
        {archive.catalogueConflicts.map((item) => <p key={item}>{item}</p>)}
        {archive.missingLabels.length > 0 && <p>Missing accepted labels · {archive.missingLabels.join(', ')}</p>}
        <details className="mt-3">
          <summary className="cursor-pointer text-brand-text-1">Inspect receipts and revisions</summary>
          <ul className="my-3">{archive.byRevision.map((row) => <li key={row.revision}>{row.revision} · {row.latestFreezes} latest freezes</li>)}</ul>
          <p className="mb-3 text-xs">Verified manifest SHA-256 · <code>{archive.manifestSha256}</code></p>
          <ul className="divide-y divide-brand-border">{archive.receipts.map((row) => <li key={row.id} className="grid gap-1 py-2 sm:grid-cols-2">
            <span>{row.name ?? row.id}<code className="block text-xs">{row.id}</code></span>
            <span>{row.revision ? <>{row.revision} · {row.recorded?.slice(0, 10)}{!row.lifecycleMarkers && ' · Incomplete marker set'}</> : 'No verified freeze receipt'}</span>
          </li>)}</ul>
        </details>
      </section>
      <section className={panel} aria-labelledby="archived-transitions">
        <h2 id="archived-transitions" className={heading}>Recorded transitions</h2>
        <p className="mt-2">The final revision has {archive.stages.length} recorded transitions. Layer exits check for analysis, decision, execution or disposition, integrity and freeze records across revisions before each exit.</p>
        {archive.invalidTransitions > 0 && <p>Invalid transition records · {archive.invalidTransitions}</p>}
        {archive.conflicts.map((item) => <p key={item}>{item}</p>)}
        <ol className="mt-3 divide-y divide-brand-border">{archive.stages.map((stage) => <li className="grid gap-1 py-2 sm:grid-cols-2" key={stage.to}>
          <span>{stage.from && <>{stageName(stage.from)} → </>}{stageName(stage.to)}</span>
          <span>{stage.bound ? 'Receipt matches definition' : 'Check receipt order or digest'}
            {stage.lanes !== null && ` · ${stage.lanes} of 5 foundation lanes`}
            {stage.layerAssets !== null && ` · ${stage.layerAssets - stage.missing.length} of ${stage.layerAssets} with all markers`}
            {stage.missing.length > 0 && ` · Missing markers for ${stage.missing.join(', ')}`}
          </span>
        </li>)}</ol>
      </section>
      <section className={panel} aria-labelledby="registry-comparison">
        <h2 id="registry-comparison" className={heading}>Comparison with today’s registry</h2>
        {!registry ? <p>Registry comparison unavailable.</p> : <div className="mt-2 space-y-2">
          <p>{registry.registry} entries · {registry.population} after historical exclusions · {registry.changed.length} layer or dependency changes</p>
          <p>{registry.candidateDigest ? 'A candidate can be constructed, but it has no approval.' : 'The registry cannot produce a valid replacement under the historical rules.'} This comparison leaves the archive unchanged.</p>
          {registry.additions.length > 0 && <p>Added · {registry.additions.join(', ')}</p>}
          {registry.removals.length > 0 && <p>Removed · {registry.removals.join(', ')}</p>}
          {registry.unresolved.length > 0 && <p>Unresolved execution obligations · {registry.unresolved.join(', ')}</p>}
          {registry.missingLabels.length > 0 && <p>Outside the accepted label catalogue · {registry.missingLabels.join(', ')}</p>}
          <details>
            <summary className="cursor-pointer text-brand-text-1">Inspect registry differences</summary>
            <ul className="mt-2 divide-y divide-brand-border">{registry.rows.filter((row) => registry.changed.includes(row.id) || !row.acceptedLabel || row.obligation === 'unresolved').map((row) => <li className="py-2" key={row.id}>
              <code>{row.id}</code> · {row.included ? row.obligation : 'Excluded from the historical count'}
              {row.proposedName && <p>Unversioned registry name · {row.proposedName}</p>}
              {row.historicalLayer && row.historicalLayer !== row.layer && <p>{stageName(row.historicalLayer)} → {stageName(row.layer)}</p>}
              {row.addedDependencies.length > 0 && <p>Added dependencies · {row.addedDependencies.join(', ')}</p>}
              {row.removedDependencies.length > 0 && <p>Removed dependencies · {row.removedDependencies.join(', ')}</p>}
            </li>)}</ul>
          </details>
        </div>}
      </section>
    </>}
  </article>
}
