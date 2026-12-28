
'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { comparisonReport, comparisonRequest, type ChartSource, type ComparisonReport } from '@/lib/btr/contract'
import { BtrReport } from './BtrReport'
import styles from './btr.module.css'

type Source = 'range' | 'document' | 'unknown' | 'conflict'
type Draft = {
  first: string
  last: string
  other: string
  zone: string
  latitude: string
  longitude: string
  recording: 'rounded' | 'truncated' | 'unknown'
  otherRecording: 'rounded' | 'truncated' | 'unknown'
  documentField: 'birth' | 'filing' | 'unknown'
  otherDocumentField: 'birth' | 'filing' | 'unknown'
}
const empty: Draft = {
  first: '', last: '', other: '', zone: '', latitude: '', longitude: '',
  recording: 'unknown', otherRecording: 'unknown', documentField: 'unknown',
  otherDocumentField: 'unknown',
}

const errors: Record<string, string> = {
  invalid_zone: 'Enter a valid time zone such as Asia/Kathmandu or America/New_York.',
  invalid_local_minute: 'Part of the range falls in a local clock gap or uses a historical offset outside minute resolution.',
  nonexistent_civil_second: 'The recorded minute overlaps a local clock gap. Check the printed time or offset.',
  range_limit: 'Enter an earliest and latest time between 1 minute and 3 hours apart.',
  unsupported_year: 'The calculation supports dates from 1800 through 2399 where ephemeris files are available.',
  calculation_unavailable: 'The calculation is temporarily unavailable or the inputs fall outside verified coverage.',
  busy: 'The comparison service is busy. Try again in a minute.',
  disabled: 'Birth time comparison is temporarily unavailable.',
  chart_not_found: 'That chart is no longer available. Choose another chart or use a private draft.',
  unauthorized: 'Your session has ended. Sign in again to continue.',
  forbidden: 'Your account cannot use this service.',
}

async function post(path: string, body: unknown, signal: AbortSignal) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    cache: 'no-store',
    signal,
    body: JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(errors[data?.reason] ?? 'Check the dates, times, and location before trying again.')
  return data
}

function chartDraft(chart: ChartSource): Draft {
  return {
    ...empty,
    first: chart.date && chart.time ? chart.date + 'T' + chart.time.slice(0, 5) : '',
    zone: chart.zone ?? '', latitude: chart.latitude?.toString() ?? '', longitude: chart.longitude?.toString() ?? '',
  }
}

function DocumentQuestions({ field, recording, changeField, changeRecording }: {
  field: Draft['documentField']
  recording: Draft['recording']
  changeField: (value: Draft['documentField']) => void
  changeRecording: (value: Draft['recording']) => void
}) {
  return <>
    <label className={styles.field}>What does this field describe?
      <select value={field} onChange={event => changeField(event.target.value as Draft['documentField'])}>
        <option value="unknown">I’m unsure</option>
        <option value="birth">Time of birth</option>
        <option value="filing">Filing or registration time</option>
      </select>
    </label>
    {field === 'birth' && <label className={styles.field}>How was the minute recorded?
      <select value={recording} onChange={event => changeRecording(event.target.value as Draft['recording'])}>
        <option value="unknown">Unknown · compare rounding and truncation</option>
        <option value="rounded">Rounded to the nearest minute</option>
        <option value="truncated">Seconds dropped</option>
      </select>
    </label>}
  </>
}

export function BtrWorkspace({ charts, initialChart }: {
  charts: { id: string; name: string | null }[]
  initialChart: string
}) {
  const [selection, setSelection] = useState(initialChart)
  const [chart, setChart] = useState<ChartSource>()
  const [step, setStep] = useState<'start' | 'source' | 'details' | 'review' | 'result'>('start')
  const [source, setSource] = useState<Source>('range')
  const [draft, setDraft] = useState<Draft>(empty)
  const [result, setResult] = useState<ComparisonReport[]>([])
  const [selectedResult, setSelectedResult] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    heading.current?.focus()
  }, [step])
  useEffect(() => {
    function clearSession(event?: PageTransitionEvent) {
      pending.current?.abort()
      pending.current = null
      setSelection('')
      setChart(undefined)
      setDraft(empty)
      setResult([])
      setSelectedResult(0)
      setError('')
      setBusy(false)
      setStep('start')
      if (event?.persisted) window.location.reload()
    }
    const restoreSession = (event: PageTransitionEvent) => {
      if (event.persisted) clearSession(event)
    }
    window.addEventListener('pagehide', clearSession)
    window.addEventListener('pageshow', restoreSession)
    return () => {
      window.removeEventListener('pagehide', clearSession)
      window.removeEventListener('pageshow', restoreSession)
      pending.current?.abort()
    }
  }, [])

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft(previous => ({ ...previous, [key]: value }))
    setResult([])
    setError('')
  }

  async function request(action: (signal: AbortSignal) => Promise<void>) {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      await action(controller.signal)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Try again.')
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setBusy(false)
      }
    }
  }

  function start(direct = false) {
    void request(async signal => {
      const chosen: ChartSource | undefined = selection ? await post('/api/btr/chart', selection, signal) : undefined
      if (signal.aborted) return
      setChart(chosen)
      setDraft(chosen ? chartDraft(chosen) : empty)
      setSource('range')
      setStep(direct ? 'details' : 'source')
    })
  }

  function reset() {
    pending.current?.abort()
    pending.current = null
    setBusy(false)
    setChart(undefined)
    setSelection('')
    setDraft(empty)
    setResult([])
    setSelectedResult(0)
    setError('')
    setStep('start')
  }

  function inputs() {
    const place = {
      latitude: draft.latitude.trim() ? Number(draft.latitude) : NaN,
      longitude: draft.longitude.trim() ? Number(draft.longitude) : NaN,
      zone: draft.zone.trim(),
      ...(chart ? { chartId: chart.id } : {}),
    }
    if (source === 'range') return [{ ...place, kind: 'range', first: draft.first, last: draft.last, recording: 'reported' }]
    return [
      { ...place, kind: 'minute', first: draft.first, recording: draft.recording },
      ...(source === 'conflict' ? [{ ...place, kind: 'minute', first: draft.other, recording: draft.otherRecording }] : []),
    ]
  }

  function review(event: FormEvent) {
    event.preventDefault()
    if (source !== 'range' && (draft.documentField !== 'birth'
      || (source === 'conflict' && draft.otherDocumentField !== 'birth'))) {
      setError('Use a time identified as the time of birth. Filing and unidentified times cannot establish the birth range.')
      return
    }
    if (!inputs().every(input => comparisonRequest.safeParse(input).success)) {
      setError('Enter valid local dates and times, a time zone, and both coordinates.')
      return
    }
    setStep('review')
  }

  function compare() {
    void request(async signal => {
      const reports: ComparisonReport[] = []
      for (const input of inputs()) {
        const value = await post('/api/btr/compare', input, signal)
        reports.push(comparisonReport.parse(value))
      }
      if (signal.aborted) return
      setResult(reports)
      setSelectedResult(0)
      setStep('result')
    })
  }

  const recorded = chart?.date && chart.time ? '\u200e' + chart.date + ' ' + chart.time : undefined

  return <div className={styles.background}>
    <div className={'j1-container ' + styles.page} aria-labelledby="btr-title">
      <header>
        <h1 id="btr-title">Birth Time Rectification</h1>
        <p>See which parts of your chart change across the times you remember. Life events are optional.</p>
      </header>
      <div className={styles.grid}>
        <section className={styles.panel} aria-busy={busy}>
          <h2 tabIndex={-1} ref={heading}>{{
            start: 'How would you like to start?', source: 'Where did the time come from?',
            details: source === 'unknown' ? 'What could help narrow it down?' : 'Which time should we check?',
            review: 'Check the inputs', result: 'Your time comparison',
          }[step]}</h2>
          {step === 'start' && <>
            <label className={styles.field}>Chart or private draft
              <select value={selection} disabled={busy} onChange={event => setSelection(event.target.value)}>
                <option value="">Private draft</option>
                {charts.map(item => <option key={item.id} value={item.id}>{item.name || 'Unnamed chart'}</option>)}
              </select>
            </label>
            <div className={styles.row}>
              <button className={styles.primary} disabled={busy} onClick={() => start()}>Talk it through</button>
              <button disabled={busy} onClick={() => start(true)}>Enter a time range</button>
            </div>
          </>}
          {step === 'source' && <>
            <p>Choose what you know. You can revise it before running a comparison.</p>
            <div className={styles.row}>
              {([
                ['range', 'I know a range'], ['document', 'I have a printed time'],
                ['conflict', 'I have two different records'], ['unknown', 'I’m unsure'],
              ] as const).map(([value, text]) => <button key={value} onClick={() => {
                setSource(value)
                setError('')
                setStep('details')
              }}>{text}</button>)}
            </div>
          </>}
          {step === 'details' && (source === 'unknown' ? <>
            <p>Ask for the earliest and latest plausible local times. A person who was there or a document that identifies the time of birth may help.</p>
            <p><strong>Time range is unresolved.</strong></p>
            <button onClick={() => setStep('source')}>Choose another source</button>
          </> : <form onSubmit={review}>
            <p>{source === 'range' ? 'Enter the earliest and latest plausible local times. Include the next date if the range crosses midnight.'
              : 'Use a field explicitly identified as the time of birth. A registration time can refer to a different day.'}</p>
            {source !== 'range' && <DocumentQuestions field={draft.documentField} recording={draft.recording}
              changeField={value => update('documentField', value)} changeRecording={value => update('recording', value)} />}
            <label className={styles.field}>{source === 'range' ? 'Earliest local time' : 'Printed birth minute'}
              <input type="datetime-local" required value={draft.first} onChange={event => update('first', event.target.value)} />
            </label>
            {source === 'range' && <label className={styles.field}>Latest local time
              <input type="datetime-local" required value={draft.last} onChange={event => update('last', event.target.value)} />
            </label>}
            {source === 'conflict' && <fieldset>
              <legend>Second record</legend>
              <DocumentQuestions field={draft.otherDocumentField} recording={draft.otherRecording}
                changeField={value => update('otherDocumentField', value)} changeRecording={value => update('otherRecording', value)} />
              <label className={styles.field}>Second printed birth minute
                <input type="datetime-local" required value={draft.other} onChange={event => update('other', event.target.value)} />
              </label>
            </fieldset>}
            <label className={styles.field}>Time zone at birth
              <input required maxLength={80} value={draft.zone} placeholder="Asia/Kathmandu"
                onChange={event => update('zone', event.target.value)} />
            </label>
            <div className={styles.pair}>
              <label className={styles.field}>Latitude
                <input type="number" step="any" required value={draft.latitude}
                  onChange={event => update('latitude', event.target.value)} />
              </label>
              <label className={styles.field}>Longitude
                <input type="number" step="any" required value={draft.longitude}
                  onChange={event => update('longitude', event.target.value)} />
              </label>
            </div>
            <div className={styles.row}>
              <button className={styles.primary}>Review</button>
              <button type="button" onClick={() => { setError(''); setStep('source') }}>Change source</button>
            </div>
          </form>)}
          {step === 'review' && <>
            <ul>{inputs().map((input, index) => <li key={index}>
              {input.kind === 'range' ? 'Range' : 'Record ' + (index + 1)} · {input.first.replace('T', ' ')}
              {'last' in input && input.last ? ' to ' + input.last.replace('T', ' ') : ' · ' + input.recording}
            </li>)}</ul>
            <p>{draft.zone} · {draft.latitude}, {draft.longitude}</p>
            <div className={styles.row}>
              <button className={styles.primary} disabled={busy} onClick={compare}>{busy ? 'Comparing…' : 'Compare times'}</button>
              <button disabled={busy} onClick={() => { setError(''); setStep('details') }}>Edit</button>
            </div>
          </>}
          {step === 'result' && result[selectedResult] && <>
            {result.length > 1 && <label className={styles.field}>Source result
              <select value={selectedResult} onChange={event => setSelectedResult(Number(event.target.value))}>
                <option value={0}>First record</option>
                <option value={1}>Second record</option>
              </select>
            </label>}
            <BtrReport key={result[selectedResult].digest} report={result[selectedResult]} recorded={recorded} />
            <div className={styles.row}>
              <button onClick={() => window.print()}>Print report</button>
              <button onClick={() => { setResult([]); setStep('details') }}>Revisit the inputs</button>
            </div>
          </>}
          {error && <p role="alert">{error}</p>}
        </section>
        <aside className={styles.panel} aria-label="Session">
          <h2>This session</h2>
          <p>{chart?.name || 'Private draft'}</p>
          {recorded && <p>Recorded time <strong>{recorded}</strong></p>}
          {chart?.place && <p>{chart.place}</p>}
          <p>Use this report to compare possibilities. Your recorded time is preserved.</p>
          {step !== 'start' && <button onClick={reset}>Start over</button>}
        </aside>
      </div>
    </div>
  </div>
}
