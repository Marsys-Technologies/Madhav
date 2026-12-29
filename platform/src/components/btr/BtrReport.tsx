
'use client'

import { useState } from 'react'
import type { ComparisonReport } from '@/lib/btr/contract'
import styles from './btr.module.css'

const signs = ['', 'Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo',
  'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces']
const features = [
  ['d1', 'Main chart (D1)'],
  ['d9', 'Navamsa (D9)'],
  ['d10', 'Dashamsa (D10)'],
] as const

function label(local: string) {
  return local.slice(0, 19).replace('T', ' ') + ' (UTC' + local.slice(19) + ')'
}

export function BtrReport({ report, recorded }: { report: ComparisonReport; recorded?: string }) {
  const [selected, setSelected] = useState(0)
  const [point, setPoint] = useState(0)
  const run = report.runs[selected]
  const sample = run.samples[point]
  return <div>
    <h2>What changes across the sampled times?</h2>
    {recorded && <p>Recorded label <strong>{recorded}</strong></p>}
    <p>Compared in <strong>{report.zone}</strong> at one-{report.step_seconds === 1 ? 'second' : 'minute'} intervals.
      Each row shows the rising sign. A change is bracketed by the samples on either side.</p>
    <label className={styles.field}>
      Calculation and clock alternative
      <select value={selected} onChange={event => { setSelected(Number(event.target.value)); setPoint(0) }}>
        {report.runs.map((row, i) => <option key={i} value={i}>
          {row.mode === 'lahiri' ? 'Lahiri' : 'KP'}
          {row.recording !== 'reported' ? ' · ' + row.recording : ''}
          {report.runs.some(item => item.fold === 1) ? ' · clock alternative ' + (row.fold + 1) : ''}
        </option>)}
      </select>
    </label>
    <label className={styles.field}>
      Explore a sample
      <input type="range" min={0} max={run.samples.length - 1} value={point}
        aria-valuetext={label(sample.local)} onChange={event => setPoint(Number(event.target.value))} />
    </label>
    <output aria-live="polite"><strong>{label(sample.local)}</strong></output>
    <dl className={styles.features}>
      {features.map(([id, title]) => {
        const changes = run.samples.flatMap((row, i) => i > 0 && row[id] !== run.samples[i - 1][id] ? [i] : [])
        const states = new Set(report.runs.flatMap(alt => alt.samples.map(row => row[id])))
        return <div key={id}>
          <dt>{title}</dt>
          <dd>
            <strong>{signs[sample[id]]}</strong>
            <p>{states.size === 1 ? 'Same sign at every sample across all alternatives.'
              : 'Signs across all alternatives: ' + Array.from(states, value => signs[value]).join(', ') + '.'}</p>
            <details>
              <summary>{changes.length ? changes.length + ' change brackets' : 'No sampled changes in this alternative'}</summary>
              {changes.length > 0 ? <ul>{changes.map(i => <li key={i}>
                {signs[run.samples[i - 1][id]]} to {signs[run.samples[i][id]]}
                {' between ' + label(run.samples[i - 1].local) + ' and ' + label(run.samples[i].local)}
              </li>)}</ul> : <p>{label(run.samples[0].local)} to {label(run.samples.at(-1)!.local)}</p>}
            </details>
          </dd>
        </div>
      })}
    </dl>
    <p><strong>Birth time remains unresolved.</strong> Check how the time was recorded or compare a second source.</p>
    <details>
      <summary>Calculation details</summary>
      <p>Fixed coordinates, whole sign, geocentric Swiss Ephemeris {report.provenance.engine}.
        Lahiri and KP use a 365.25-day year and the same civil-to-UTC input.</p>
      <p className={styles.digest}>Run identifier {report.digest}</p>
    </details>
  </div>
}
