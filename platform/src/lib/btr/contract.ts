
import { z } from 'zod'

export const chartIdSchema = z.uuid()
const minute = z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$/)
const place = {
  zone: z.string().max(80).regex(/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/),
  latitude: z.number().gt(-90).lt(90),
  longitude: z.number().min(-180).max(180),
}

export const comparisonRequest = z.discriminatedUnion('kind', [
  z.strictObject({ ...place, kind: z.literal('range'), recording: z.literal('reported'), first: minute, last: minute, chartId: chartIdSchema.optional() }),
  z.strictObject({ ...place, kind: z.literal('minute'), recording: z.enum(['rounded', 'truncated', 'unknown']), first: minute, chartId: chartIdSchema.optional() }),
])
export type ComparisonRequest = z.infer<typeof comparisonRequest>

const sign = z.number().int().min(1).max(12)
const pin = z.string().regex(/^[0-9a-f]{64}$/)
export const comparisonReport = z.object({
  status: z.literal('sampled'),
  version: z.literal(1),
  step_seconds: z.union([z.literal(1), z.literal(60)]),
  zone: place.zone,
  digest: pin,
  runs: z.array(z.object({
    mode: z.enum(['lahiri', 'kp']),
    fold: z.number().int().min(0).max(1),
    recording: z.enum(['reported', 'rounded', 'truncated']),
    samples: z.array(z.object({
      local: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[+-][0-9]{2}:[0-9]{2}$/),
      d1: sign,
      d9: sign,
      d10: sign,
    })).min(2).max(181),
  })).min(2).max(8),
  provenance: z.object({
    engine: z.string(), binding: z.string(), files: z.record(z.string(), pin),
    zone_digest: pin, implementation: pin, day_count: z.literal(365.25),
  }),
})

export type ComparisonReport = z.infer<typeof comparisonReport>
export type ChartSource = {
  id: string
  name: string | null
  date: string | null
  time: string | null
  place: string | null
  latitude: number | null
  longitude: number | null
  zone: string | null
}
