import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const { query } = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('@/lib/db/client', () => ({ query }))
vi.mock('@/lib/auth/access-control', () => ({
  getServerUserWithProfile: vi.fn(async () => ({ user: { uid: 'admin-1' }, profile: { role: 'super_admin' } })),
}))

import TrackerPage from '../page'

afterEach(() => vi.resetAllMocks())

it('separates a failed active-build read, an empty recent result and an unavailable matrix', async () => {
  query.mockRejectedValueOnce(new Error('data source offline')).mockResolvedValueOnce({ rows: [] })

  render(await TrackerPage({}))

  const active = screen.getByRole('region', { name: 'Active Builds' })
  expect(within(active).getByRole('alert')).toHaveTextContent('Build records could not be read')
  expect(screen.getByText('No builds.', { exact: true })).toBeInTheDocument()
  expect(screen.getByText(/Per-ayanamsha history is unavailable/)).toBeInTheDocument()
})

it('uses creation order for the 50-run archive and retains completed counts and chart link', async () => {
  query.mockResolvedValueOnce({ rows: [{run:'a1',chart_id:'synthetic',chart:'Example',state:'failed',completed_assets:3,planned_assets:8}] })
  render(await TrackerPage({searchParams:Promise.resolve({view:'latest'})}))
  expect(query).toHaveBeenCalledTimes(1)
  expect(query.mock.calls[0][0]).toMatch(/ORDER BY b.created_at DESC,b.id LIMIT 50/)
  expect(screen.getByText('3 / 8')).toBeVisible()
  expect(screen.getByRole('link',{name:'Example'})).toHaveAttribute('href','/clients/synthetic/nirmana')
  expect(screen.queryByText('Engine')).toBeNull()
})

it('preserves search and paging across the latest 50, resetting to page one when filtered', async () => {
  query.mockResolvedValueOnce({ rows: Array.from({length:50},(_,i) => ({
    run: 'job-'+i, chart_id:'synthetic', chart:'Example '+i, state:'completed', completed_assets:8, planned_assets:8,
  })) })
  render(await TrackerPage({searchParams:Promise.resolve({view:'latest'})}))
  expect(screen.queryByText('job-49')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Next records'}))
  expect(screen.getByText('job-49')).toBeVisible()
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'job-14'}})
  expect(screen.getByText('job-14')).toBeVisible()
  expect(screen.queryByText('job-49')).toBeNull()
})
