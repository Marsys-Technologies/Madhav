import { describe, it, expect, vi, beforeEach } from 'vitest'

const queryMock = vi.fn()
vi.mock('@/lib/db/client', () => ({ query: (...a: unknown[]) => queryMock(...a) }))

import { queryRectificationCapability } from '../layers/L4_phala/query_phala_calibration'

type Content = Record<string, unknown>

beforeEach(() => {
  queryMock.mockReset()
  queryMock.mockImplementation(async (sql: string) => {
    expect(sql).not.toMatch(/lel_|confidence|phala_rectification_best|win_margin/)
    return { rows: [{ total: '37', candidates: [{ ayanamsha_id: 'lahiri', offset_minutes: 0 }] }] }
  })
})

async function run(args: Record<string, unknown>): Promise<Content> {
  const r = await queryRectificationCapability.handler({ chart_id: 'c1', ...args }, undefined)
  return r.content as Content
}


describe('structural scan labels', () => {
  it.each([['lahiri_chitrapaksha', 'primary'], ['krishnamurti', 'kp only'], ['all', 'all five']])(
    'labels %s without a consensus estimate', async (ayanamsha_id, label) => {
      const content = await run({ ayanamsha_id })
      expect(content.candidates_basis).toContain(label)
      expect(content.method).toBe('sign_stability_only')
      expect(content).not.toHaveProperty('best_candidate_basis')
    })
  it('rejects invalid filters and pagination before SQL', async () => {
    for (const args of [{ offset: NaN }, { top_k: 1.3 }, { ayanamsha_id: '__proto__' }]) {
      expect(await run(args)).toHaveProperty('error')
    }
    expect(queryMock).not.toHaveBeenCalled()
  })
})
