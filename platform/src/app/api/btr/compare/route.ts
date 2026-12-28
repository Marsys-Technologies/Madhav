
import { NextResponse } from 'next/server'
import { getServerUserWithProfile } from '@/lib/auth/access-control'
import { comparisonReport, comparisonRequest } from '@/lib/btr/contract'
import { admission, readJson, readSource, reply } from '@/lib/btr/server'

const reasons = new Set(['invalid_clock', 'invalid_input', 'invalid_coordinates', 'invalid_recording',
  'invalid_local_minute', 'unsupported_year', 'range_limit', 'nonexistent_civil_second',
  'invalid_zone', 'calculation_unavailable', 'busy'])

export async function POST(request: Request) {
  try {
    const principal = admission(request, await getServerUserWithProfile())
    if (principal instanceof NextResponse) return principal
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return reply({ reason: 'invalid_input' }, 415)
    }
    let input: unknown
    try {
      input = await readJson(request, 2048)
    } catch {
      return reply({ reason: 'invalid_input' }, 400)
    }
    const parsed = comparisonRequest.safeParse(input)
    if (!parsed.success) return reply({ reason: 'invalid_input' }, 400)

    const { chartId, ...clock } = parsed.data
    if (chartId && !await readSource(principal, chartId)) return reply({ reason: 'chart_not_found' }, 404)

    const url = process.env.PYTHON_SIDECAR_URL
    const key = process.env.PYTHON_SIDECAR_API_KEY
    if (!url || !key) return reply({ reason: 'calculation_unavailable' }, 503)
    const response = await fetch(new URL('/api/compute/btr/v1/compare', url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
      body: JSON.stringify(clock),
    })
    if (response.status === 429) return reply({ reason: 'busy' }, 429)
    if (!response.ok) return reply({ reason: 'calculation_unavailable' }, 503)
    const result = await readJson(response, 400_000)
    const report = comparisonReport.safeParse(result)
    if (report.success && report.data.zone === clock.zone
      && report.data.step_seconds === (clock.kind === 'range' ? 60 : 1)) return reply(report.data)
    const reason = result && typeof result === 'object' && 'reason' in result ? result.reason : undefined
    if (typeof reason === 'string' && reasons.has(reason)) {
      return reply({ reason }, reason === 'calculation_unavailable' ? 503 : 422)
    }
    return reply({ reason: 'calculation_unavailable' }, 503)
  } catch {
    return reply({ reason: 'calculation_unavailable' }, 503)
  }
}
