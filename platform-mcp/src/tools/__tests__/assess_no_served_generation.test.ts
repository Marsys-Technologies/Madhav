import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Principal } from '../../types.js'

const { mockCallCapability } = vi.hoisted(() => ({
  mockCallCapability: vi.fn(),
}))

vi.mock('../../lib/registry_capability.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/registry_capability.js')>()
  return {
    ...actual,
    callRegistryCapability: (...args: unknown[]) => mockCallCapability(...args),
  }
})

import { registerRegistryBridgeTools } from '../registry_bridge.js'

const CHART_ID = '482012f1-710e-4a25-994a-93821f5871aa'
const BUILD_ID = 'f23b614a-c7b6-448c-881c-573f20dab76c'
const PRINCIPAL: Principal = { user_uid: 'test-user', key_id: 'test-key', role: 'super_admin' }

type ToolHandler = (args: Record<string, unknown>) => Promise<{
  structuredContent?: { type: 'object'; object: Record<string, unknown> }
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}>

function makeCapturingServer(): { server: McpServer; handlers: Map<string, ToolHandler> } {
  const handlers = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _schema: unknown, handler: ToolHandler) => {
      handlers.set(name, handler)
    },
  } as unknown as McpServer
  return { server, handlers }
}

beforeEach(() => {
  mockCallCapability.mockReset()
})

describe('assess_* refusal disclosure on no_served_generation', () => {
  it('passes through upstream_error_code, unresolved_assets, and withheld_builds while preserving the frozen kernel contract', async () => {
    mockCallCapability.mockImplementation(async (uri: string) => {
      if (uri === 'marsys://tool/L-DOMAIN/assess_career') {
        return {
          is_error: true,
          content: {
            error: 'assess_career: no chart receipt resolves to a served generation; refusing unfenced fact reads.',
            code: 'no_served_generation',
            chart_id: CHART_ID,
            unresolved_assets: [{ asset_id: 'ga_tajaka', reason: 'receipt_not_fresh' }],
            withheld_builds: [{
              build_id: BUILD_ID,
              unresolved_asset_ids: ['ga_tajaka'],
              resolved_asset_ids: ['ga_positions', 'ga_strength'],
            }],
          },
        }
      }
      return { is_error: false, content: {} }
    })

    const { server, handlers } = makeCapturingServer()
    registerRegistryBridgeTools(server, PRINCIPAL)
    const assessCareer = handlers.get('assess_career')!
    const result = await assessCareer({ chart_id: CHART_ID })
    const payload = result.structuredContent?.object as Record<string, unknown>
    const kernel = payload['kernel'] as Record<string, unknown>
    const grounding = payload['grounding'] as Record<string, unknown>
    const flags = kernel['flags'] as Array<{ code: string; detail: string }>

    expect(kernel['verdict']).toBe('')
    expect(kernel['verdict_status']).toBe('unknown')
    expect(kernel['unknown_reason']).toBe('upstream_assessment_error')
    expect(kernel['upstream_error_code']).toBe('no_served_generation')
    expect(flags.some((f) => f.code === 'served_generation_unresolved_assets' && f.detail.includes('ga_tajaka'))).toBe(true)
    expect(grounding['upstream_error_code']).toBe('no_served_generation')
    expect(grounding['unresolved_assets']).toEqual([{ asset_id: 'ga_tajaka', reason: 'receipt_not_fresh' }])
    expect(grounding['withheld_builds']).toEqual([{
      build_id: BUILD_ID,
      unresolved_asset_ids: ['ga_tajaka'],
      resolved_asset_ids: ['ga_positions', 'ga_strength'],
    }])
  })

  it('protects served_generation_unresolved_assets by flag code under tight kernel trim and omits arbitrary error strings', async () => {
    mockCallCapability.mockImplementation(async (uri: string) => {
      if (uri === 'marsys://tool/L-DOMAIN/assess_career') {
        return {
          is_error: true,
          content: {
            error: 'sensitive db error string',
            code: 'unexpected_error_code',
            chart_id: CHART_ID,
          },
        }
      }
      return { is_error: false, content: {} }
    })
    const { server, handlers } = makeCapturingServer()
    registerRegistryBridgeTools(server, PRINCIPAL)
    const assessCareer = handlers.get('assess_career')!
    const result = await assessCareer({ chart_id: CHART_ID })
    const payload = result.structuredContent?.object as Record<string, unknown>
    const kernel = payload['kernel'] as Record<string, unknown>
    const grounding = payload['grounding'] as Record<string, unknown>
    expect(kernel['upstream_error_code']).toBeUndefined()
    expect(kernel['upstream_error']).toBeUndefined()
    expect(grounding['upstream_error']).toBeUndefined()
    expect(JSON.stringify(payload)).not.toContain('sensitive db error string')
  })
})
