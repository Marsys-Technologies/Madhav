
import { NextResponse } from 'next/server'
import { getServerUserWithProfile } from '@/lib/auth/access-control'
import { chartIdSchema } from '@/lib/btr/contract'
import { admission, readJson, readSource, reply } from '@/lib/btr/server'

export async function POST(request: Request) {
  try {
    const principal = admission(request, await getServerUserWithProfile())
    if (principal instanceof NextResponse) return principal
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return reply({ reason: 'invalid_input' }, 415)
    }
    const body = await readJson(request, 256).catch(() => null)
    const id = chartIdSchema.safeParse(body)
    if (!id.success) return reply({ reason: 'invalid_input' }, 400)
    const chart = await readSource(principal, id.data)
    return chart ? reply(chart) : reply({ reason: 'chart_not_found' }, 404)
  } catch {
    return reply({ reason: 'calculation_unavailable' }, 503)
  }
}
