import { expect, it, vi } from 'vitest'
import { query } from '@/lib/db/client'
import { querySignalsCapability } from '../query_signals'

vi.mock('@/lib/db/client', () => ({
  query: vi.fn(async (sql: string) => ({
    rows: sql.includes('COUNT(*)') ? [{ total: '0' }] : [],
  })),
}))

const chart_id = '11111111-1111-4111-8111-111111111111'

it('rejects unknown valences before accessing the database', async () => {
  const result = await querySignalsCapability.handler({ chart_id, valence: 'positive' }, undefined)
  expect(result.is_error).toBe(true)
  expect(query).not.toHaveBeenCalled()
})

it('filters the page and count together and keeps cached valences separate', async () => {
  for (const valence of ['benefic', 'malefic', 'mixed', 'neutral']) {
    vi.mocked(query).mockClear()
    const result = await querySignalsCapability.handler({ chart_id, valence, top_k: 1 }, undefined)
    expect(result.content).toMatchObject({ filters: { valence }, total_matching_filters: 0 })
    const reads = vi.mocked(query).mock.calls.filter(([sql]) => sql.includes('FROM bodha_msr_signals m') && sql.trim().startsWith('SELECT'))
    expect(reads.length).toBeGreaterThanOrEqual(2)
    for (const [sql, params] of reads) {
      const slot = sql.match(/m\.valence = \$(\d+)/)
      expect(slot, sql).not.toBeNull()
      expect(params?.[Number(slot![1]) - 1]).toBe(valence)
    }
  }
})

it('breaks salience ties by signal ID before either candidate limit or a page boundary', async () => {
  for (const domain of [undefined, 'health']) {
    vi.mocked(query).mockClear()
    await querySignalsCapability.handler({ chart_id, domain, top_k: 10 }, undefined)
    const reads = vi.mocked(query).mock.calls.map(([sql]) => sql)
      .filter(sql => sql.includes('ORDER BY m.computed_salience'))
    expect(reads).toHaveLength(domain ? 2 : 1)
    for (const sql of reads) expect(sql).toMatch(/m\.signal_id ASC\s+LIMIT/)
  }
})
