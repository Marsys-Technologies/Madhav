import { expect, it, vi } from 'vitest'
import { adapterAnthropic } from '@/lib/adapters/providers/adapter_anthropic'
import type { ModelMeta } from '@/lib/models/registry'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/metering/context', () => ({ meterSharedModel: () => ({}) }))
vi.mock('@ai-sdk/anthropic', () => ({ anthropic: () => ({}) }))

it('passes named tools and their input schema to the Anthropic stream options', () => {
  const schema = { type: 'object' as const, properties: { date: { type: 'string' as const } }, required: ['date'] }
  const options = adapterAnthropic.prepareRequest({
    callType: 'synthesis', messages: [], systemPrompt: '',
    tools: [{ name: 'calendar', description: 'Daily timing', parameters: schema }],
  }, { id: 'fixture', provider: 'anthropic', quirks: {} } as ModelMeta)
  expect(options.tools).toMatchObject({
    calendar: { description: 'Daily timing', inputSchema: { jsonSchema: schema } },
  })
})
