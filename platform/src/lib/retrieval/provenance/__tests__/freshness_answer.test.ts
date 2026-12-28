import { expect, it, vi } from 'vitest'
import { query } from '@/lib/db/client'
import { deriveDefect001Note, withAnswerFreshness } from '../freshness_notes'

vi.mock('@/lib/db/client', () => ({ query: vi.fn() }))

it('shares only the same whole-chart census within one composed answer', async () => {
  const calls = vi.mocked(query)
  calls.mockResolvedValue({ rows: [{ total_refs: '20', orphan_refs: '1' }] } as never)
  const census = () => deriveDefect001Note('first')
  await withAnswerFreshness(async () => {
    const [a, b] = await Promise.all([census(), census()])
    expect(a.metrics).toEqual(b.metrics)
    expect(a.metrics.orphan_pct).toBe(5)
    expect(calls).toHaveBeenCalledTimes(1)
    await deriveDefect001Note('second')
    await deriveDefect001Note('first', ['sample'])
    expect(calls).toHaveBeenCalledTimes(3)
  })
  await withAnswerFreshness(census)
  await census()
  expect(calls).toHaveBeenCalledTimes(5)
})
