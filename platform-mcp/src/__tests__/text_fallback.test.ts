import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { applyStrictSchemaGate, type StrictSchemaGateServer } from '../lib/strict_tool_schema_gate.js'
import { applyTextFallback, expandPointerText, MAX_FALLBACK_TEXT_BYTES, wantsFullText, type TextFallbackServer } from '../lib/text_fallback.js'

const POINTER = '[budget-capped response — see structuredContent; text duplicate suppressed for this instrument per R5.1 C1]'
const DATA = { graha: 'Mercury', narration: 'Budha — 3rd + 6th lord' }
const pointerResult = () => ({
  structuredContent: { type: 'object' as const, object: DATA },
  content: [{ type: 'text' as const, text: POINTER }],
})

async function call(name: string, fullText: boolean) {
  const server = new McpServer({ name: 't', version: '1' })
  if (fullText) applyTextFallback(server as unknown as TextFallbackServer)
  applyStrictSchemaGate(server as unknown as StrictSchemaGateServer)
  server.tool('graha_portrait', 'excluded from the strict gate', { q: z.string() }, async () => pointerResult())
  server.tool('strict_tool', 're-issued through registerTool', { q: z.string() }, async () => pointerResult())
  server.registerTool('direct_tool', { inputSchema: { q: z.string() } }, async () => pointerResult())
  const client = new Client({ name: 'c', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  const result = await client.callTool({ name, arguments: { q: 'x' } })
  await client.close()
  return result as { content: Array<{ text: string }>; structuredContent: unknown }
}

describe('text fallback', () => {
  it.each(['graha_portrait', 'strict_tool', 'direct_tool'])('%s serves the payload as text when asked', async (name) => {
    const result = await call(name, true)
    expect(JSON.parse(result.content[0].text)).toEqual(DATA)
    expect(result.structuredContent).toEqual({ type: 'object', object: DATA })
  })

  it.each(['graha_portrait', 'strict_tool', 'direct_tool'])('%s keeps the pointer by default', async (name) => {
    expect((await call(name, false)).content[0].text).toBe(POINTER)
  })

  it('leaves real text, errors and results without structuredContent alone', () => {
    const real = { structuredContent: { object: DATA }, content: [{ type: 'text', text: '{"a":1}' }] }
    const noStructured = { content: [{ type: 'text', text: POINTER }], isError: true }
    expect(expandPointerText(real)).toBe(real)
    expect(expandPointerText(noStructured)).toBe(noStructured)
    expect(expandPointerText(undefined)).toBeUndefined()
  })

  it('says so, rather than flooding the client, when the payload is over the limit', () => {
    const structuredContent = { object: { rows: 'x'.repeat(MAX_FALLBACK_TEXT_BYTES) } }
    const result = expandPointerText({ structuredContent, content: [{ type: 'text', text: POINTER }] })
    expect(result.content[0].text).toMatch(/^\[response too large for a text-only client: \d+ bytes/)
    expect(result.content[0].text.length).toBeLessThan(400)
    expect(result.structuredContent).toBe(structuredContent)
  })

  it('is asked for by header or by the gemini family only', () => {
    expect(wantsFullText('full', 'universal')).toBe(true)
    expect(wantsFullText(undefined, 'gemini')).toBe(true)
    expect(wantsFullText(undefined, 'anthropic')).toBe(false)
    expect(wantsFullText('off', 'universal')).toBe(false)
    expect(wantsFullText(['full'], 'universal')).toBe(false)
  })

  it('recognises every pointer string the tools emit', () => {
    const root = fileURLToPath(new URL('../tools', import.meta.url))
    const pointers = readdirSync(root, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .flatMap((file) => [...readFileSync(join(root, file), 'utf8').matchAll(/text: '(\[[^']*see structuredContent[^']*\])'/g)])
      .map((match) => match[1])
    expect(pointers.length).toBeGreaterThanOrEqual(10)
    for (const text of pointers) {
      const result = expandPointerText({ structuredContent: { object: DATA }, content: [{ type: 'text', text }] })
      expect(result.content[0].text, text).toBe(JSON.stringify(DATA))
    }
  })
})
