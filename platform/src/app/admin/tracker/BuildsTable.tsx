'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { BuildRow } from '@/lib/build/trackerPageData'
import styles from './tracker.module.css'

export function BuildsTable({ builds, title }: { builds: BuildRow[] | null; title: string }) {
  const [search, setSearch] = useState('')
  const [requested, setPage] = useState(0)
  const matching = (builds ?? []).filter(row =>
    Object.values(row).some(value => String(value ?? '').toLowerCase().includes(search.trim().toLowerCase())))
  const page = Math.min(requested, Math.max(0, Math.ceil(matching.length / 25) - 1))
  const visible = matching.slice(page * 25, (page + 1) * 25)
  return (
    <section aria-label={title} className="min-w-0">
      <h2>{title}</h2>
      {builds && builds.length > 0 && <>
        <label className="j6-search">Search {title}
          <input type="search" value={search} onChange={event => { setSearch(event.target.value); setPage(0) }} />
        </label>
        <p role="status">{matching.length ? `Showing ${page * 25 + 1}–${page * 25 + visible.length} of ${matching.length} runs` : 'No matching runs.'}</p>
      </>}
      {!builds ? <p role="alert">Build records could not be read. Reload to try again.</p>
        : !builds.length ? <p>No builds.</p>
        : !visible.length ? null : <div className={styles.results} role="region" aria-label={`${title} records`} tabIndex={0}>
          <table className="w-full text-sm text-left">
            <thead><tr>{['Chart', 'Run', 'Status', 'Assets complete', 'Started', 'Finished'].map(label =>
              <th key={label} scope="col" className="p-3">{label}</th>)}</tr></thead>
            <tbody>{visible.map(b =>
              <tr key={b.build_id} className="border-t border-[var(--folio-divider)]">
                <th scope="row" className="p-3"><Link className="underline" href={`/clients/${b.chart_id}/nirmana`}>{b.chart_name || b.chart_id}</Link></th>
                <td className="p-3 font-mono text-xs">{b.build_id}</td>
                <td className="p-3">{b.status}</td>
                <td className="p-3">{b.steps_complete} / {b.steps_total}</td>
                <td className="p-3">{b.started_at ? new Date(b.started_at).toISOString() : '—'}</td>
                <td className="p-3">{b.finished_at ? new Date(b.finished_at).toISOString() : '—'}</td>
              </tr>)}</tbody>
          </table>
        </div>}
      {matching.length > 25 && <div className="j6-links">
        <button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous records</button>
        <button disabled={(page + 1) * 25 >= matching.length} onClick={() => setPage(page + 1)}>Next records</button>
      </div>}
    </section>
  )
}
