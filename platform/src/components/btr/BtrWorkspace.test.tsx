
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BtrWorkspace } from './BtrWorkspace'

const pin = 'a'.repeat(64)
const sample = { local: '2001-02-03T09:50:00+05:45', d1: 12, d9: 10, d10: 2 }
const samples = [sample, { ...sample, local: '2001-02-03T09:51:00+05:45', d9: 11 }]
const report = {
  status: 'sampled', version: 1, step_seconds: 60, digest: pin, zone: 'Asia/Kathmandu',
  runs: ['lahiri', 'kp'].map(mode => ({ mode, fold: 0, recording: 'reported', samples })),
  provenance: { day_count: 365.25, zone_digest: pin, implementation: pin, files: {}, engine: '2.10.03', binding: '2.10.3.2' },
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name: label => label === name }))
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

async function start(source: string) {
  render(<BtrWorkspace initialChart="" charts={[]} />)
  click('Talk it through')
  await screen.findByText('Where did the time come from?')
  click(source)
}

function place() {
  fill('Time zone at birth', 'Asia/Kathmandu')
  fill('Latitude', '27.7')
  fill('Longitude', '85.32')
}

describe('BTR conversation', () => {
  it('runs a private comparison with zero life events and clears results', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(report)))
    vi.stubGlobal('fetch', fetch)
    await start('I know a range')
    fill('Earliest local time', '2001-02-03T09:50')
    fill('Latest local time', '2001-02-03T09:51')
    place()
    click('Review')
    click('Compare times')
    await screen.findByText('Your time comparison')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      kind: 'range', first: '2001-02-03T09:50', last: '2001-02-03T09:51',
      latitude: 27.7, longitude: 85.32, zone: 'Asia/Kathmandu', recording: 'reported',
    })
    expect(screen.getAllByText('Pisces').length).toBeGreaterThan(0)
    click('Start over')
    expect(screen.queryByText('Your time comparison')).toBeNull()
  })

  it('keeps unknown times unresolved without a request', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await start('I’m unsure')
    expect(screen.getByText('Time range is unresolved.')).toBeTruthy()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects a next-day filing timestamp when a document contains conflicting fields', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await start('I have two different records')
    const fields = screen.getAllByLabelText('What does this field describe?')
    fireEvent.change(fields[0], { target: { value: 'birth' } })
    fireEvent.change(fields[1], { target: { value: 'filing' } })
    fill('Printed birth minute', '2001-02-03T23:50')
    fill('Second printed birth minute', '2001-02-04T00:10')
    place()
    click('Review')
    expect(screen.getByRole('alert').textContent).toContain('Filing and unidentified times')
    await waitFor(() => expect(fetch).not.toHaveBeenCalled())
  })
})
