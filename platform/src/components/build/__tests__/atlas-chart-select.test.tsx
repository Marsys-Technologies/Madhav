import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AtlasView } from '../AtlasView'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('exposes the Atlas chart selector under its visible label', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/api/clients'
    ? [{ chart_id: 'fixture-chart', name: 'Fixture chart' }]
    : { data: { assets: [] } },
  )))

  render(<AtlasView assets={[]} defaultChartId="fixture-chart" />)

  await screen.findByRole('option', { name: 'Fixture chart' })
  expect(screen.getByRole('combobox', { name: 'Chart' })).toHaveValue('fixture-chart')
})

it('uses the primary ID, ignores a missing default and drops late chart counts', async () => {
  let finish!: (value: Response) => void
  const late = new Promise<Response>(resolve => { finish = resolve })
  const fetcher = vi.fn(async (url: string) => {
    if (url === '/api/clients') return Response.json([
      { id: 'first', chart_id: null, name: 'One' }, { id: 'second', chart_id: 'legacy', name: 'Two' },
    ])
    if (url.endsWith('=first')) return late
    return Response.json({ data: { assets: [] }, errors: ['private server error'] })
  })
  vi.stubGlobal('fetch', fetcher)
  render(<AtlasView assets={[]} defaultChartId="absent" />)
  await screen.findByRole('option', { name: 'One' })
  const select = screen.getByRole('combobox', { name: 'Chart' })
  expect(select).toHaveValue('')
  expect(fetcher).toHaveBeenCalledTimes(1)
  fireEvent.change(select, { target: { value: 'first' } })
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
  fireEvent.change(select, { target: { value: 'second' } })
  expect(await screen.findByRole('alert')).toHaveTextContent('Chart counts are unavailable')
  await act(async () => { finish(Response.json({ data: { assets: [] } })); await late })
  expect(select).toHaveValue('second')
  expect(fetcher.mock.calls.map(call => call[0])).toEqual([
    '/api/clients', '/api/cockpit/stats?chart_id=first', '/api/cockpit/stats?chart_id=second',
  ])
  expect(screen.queryByText(/private server error|0 lit/)).toBeNull()
  fetcher.mockResolvedValueOnce(Response.json({ data: { assets: [] }, errors: [] }))
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(fetcher).toHaveBeenCalledTimes(4)
})

it('separates an unavailable directory from an empty one and never fetches default counts', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(Response.json([]))
  vi.stubGlobal('fetch', fetcher)
  render(<AtlasView assets={[]} defaultChartId="not-listed" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('option', { name: 'No charts available' })).toBeInTheDocument()
  expect(fetcher.mock.calls.map(call => call[0])).toEqual(['/api/clients', '/api/clients'])
})
