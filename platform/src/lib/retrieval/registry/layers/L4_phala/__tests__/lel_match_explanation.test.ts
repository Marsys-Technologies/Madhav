import { expect, it, vi } from 'vitest'
import { queryRectificationCapability } from '../query_phala_calibration'

const queryMock = vi.fn()
vi.mock('@/lib/db/client', () => ({ query: (...args: unknown[]) => queryMock(...args) }))

it('ignores old judgment and count columns, including positive ratings', async () => {
  queryMock.mockResolvedValueOnce({ rows: [{ total: '185', candidates: [],
    confidence_label: 'decisive', win_margin: 1, judgment_flags: { load_bearing: true },
    lel_training_events: 10, lel_training_matched: 25 }] })
  const { content } = await queryRectificationCapability.handler({ chart_id: 'a' }, undefined)
  expect(content).toMatchObject({ judgment_flags: { load_bearing: false, lel_event_count: null, events_examined: false } })
  expect(JSON.stringify(content)).not.toMatch(/decisive|training_matched|win_margin|lel_match_explanation/)
  expect(queryMock).toHaveBeenCalledTimes(1)
})
it('never reports a failed read as zero events', async () => {
  queryMock.mockRejectedValueOnce(new Error('private'))
  const result = await queryRectificationCapability.handler({ chart_id: 'a' }, undefined)
  expect(result.is_error).toBe(true)
  expect(JSON.stringify(result)).not.toMatch(/private|event_count/)
})
