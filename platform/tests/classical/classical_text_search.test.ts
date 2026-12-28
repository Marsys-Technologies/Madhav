// classical_text_search — unit test; DB calls are mocked so CI has no real connection.
import { describe, it, expect, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/db/client', () => ({
  query: vi.fn().mockResolvedValue({ rows: [] }),
}))

import { query } from '@/lib/db/client'
import { classical_text_search } from '@/lib/tools/classical_text_search'

describe('classical_text_search keyword search', () => {
  it('preserves filters and bounded terms on a partial match retry', async () => {
    vi.mocked(query).mockClear()
    await classical_text_search({ query: "Sun & Leo | (Sun):* !", schools: ['parashari'], limit: 98 })
    expect(vi.mocked(query).mock.calls.map(call => call[1])).toEqual([
      ['sun:* & leo:*', ['vedic:parashari'], ['sun', 'leo'], 20],
      ['sun:* | leo:*', ['vedic:parashari'], ['sun', 'leo'], 20],
    ])
  })

  it('does not turn punctuation into a wildcard', async () => {
    vi.mocked(query).mockClear()
    expect((await classical_text_search({ query: '%%_!!!' })).total).toBe(0)
    expect(query).not.toHaveBeenCalled()
  })

  it('returns empty results', async () => {
    const result = await classical_text_search({ query: 'Rahu in 7th house' })
    expect(result.results).toHaveLength(0)
    expect(result.total).toBe(0)
  })
})
