import { expect, it, vi } from 'vitest'
import { queryRectificationCapability } from '../query_phala_calibration'

const queryMock = vi.fn()
vi.mock('@/lib/db/client', () => ({ query: (...args: unknown[]) => queryMock(...args) }))

it.each([[0, 0], [1, 0], [37, 1], [185, 50], [185, 0]])(
  'reports the same method for %i matches and a page of %i', async (total, count) => {
    const candidates = Array.from({ length: count }, (_, offset_minutes) => ({ offset_minutes }))
    queryMock.mockResolvedValueOnce({ rows: [{ total, candidates }] })
    const { content } = await queryRectificationCapability.handler({ chart_id: 'a', offset: count ? 0 : total }, undefined)
    expect(content).toMatchObject({ total_matching: total, count, non_discriminating: true,
      freshness: 'unverified', status: total ? 'not_estimated' : 'unavailable' })
    const [sql] = queryMock.mock.calls.at(-1)!
    expect(sql).toContain('ORDER BY offset_minutes, ayanamsha_id')
    expect(sql).not.toMatch(/lel_|confidence|phala_rectification_best|win_margin/)
  })
