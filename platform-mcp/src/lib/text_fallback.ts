/**
 * text_fallback.ts — full text payloads for MCP clients that cannot read structuredContent.
 *
 * Several serializers (dualOutput above 50KB, dualOutputBudgeted always) replace the text
 * block with a short "see structuredContent" pointer to avoid sending the payload twice.
 * A client that shows its model only `content` text — Gemini through the Antigravity CLI —
 * then receives the pointer and no reading at all, with no error.
 *
 * Opt-in per request, so the S3 / R5.1 C1 wire-size rulings hold for every other client:
 *   - header `x-mcp-text-fallback: full`, or
 *   - effective model family `gemini` (x-mcp-model-family header or per-key binding).
 */

const POINTER_TEXT = /^\[(?:large payload|budget-capped response) — see structuredContent\b[^\]]*\]$/

/** Above this the text says so instead: a client that reads only text would spend its context on it. */
export const MAX_FALLBACK_TEXT_BYTES = 200_000

type ToolResult = { content?: unknown; structuredContent?: unknown }
type AnyFn = (...args: unknown[]) => unknown

export interface TextFallbackServer {
  tool: (name: string, ...rest: unknown[]) => unknown
  registerTool: (name: string, ...rest: unknown[]) => unknown
}

export function wantsFullText(header: unknown, modelFamily: string): boolean {
  return (typeof header === 'string' && header.trim().toLowerCase() === 'full') || modelFamily === 'gemini'
}

/** Replace a lone pointer text block with the payload it points at; anything else is returned as is. */
export function expandPointerText<T>(result: T): T {
  if (!result || typeof result !== 'object') return result
  const { content, structuredContent } = result as ToolResult
  if (!structuredContent || typeof structuredContent !== 'object') return result
  if (!Array.isArray(content) || content.length !== 1) return result
  const block = content[0] as { type?: unknown; text?: unknown } | null
  if (block?.type !== 'text' || typeof block.text !== 'string' || !POINTER_TEXT.test(block.text)) return result
  // Same text dualOutput serves below its threshold: the payload without the {type, object} wrapper.
  const payload = 'object' in structuredContent
    ? (structuredContent as { object: unknown }).object
    : structuredContent
  const full = JSON.stringify(payload)
  const bytes = Buffer.byteLength(full, 'utf8')
  const text = bytes <= MAX_FALLBACK_TEXT_BYTES
    ? full
    : `[response too large for a text-only client: ${bytes} bytes, limit ${MAX_FALLBACK_TEXT_BYTES}. ` +
      'No data is shown here. Call again with a narrower scope, such as one domain, a shorter date range or fewer rows.]'
  return { ...result, content: [{ ...block, text }] }
}

function wrapCallback(rest: unknown[]): unknown[] {
  const callback = rest[rest.length - 1]
  if (typeof callback !== 'function') return rest
  const wrapped = async (...args: unknown[]) => expandPointerText(await (callback as AnyFn)(...args))
  return [...rest.slice(0, -1), wrapped]
}

/**
 * Patches both registration methods in place on a fresh per-request server. Apply BEFORE
 * applyStrictSchemaGate: that gate binds `tool` and `registerTool` and re-issues through them.
 */
export function applyTextFallback(server: TextFallbackServer): void {
  const tool = server.tool.bind(server)
  const registerTool = server.registerTool.bind(server)
  server.tool = (name, ...rest) => tool(name, ...wrapCallback(rest))
  server.registerTool = (name, ...rest) => registerTool(name, ...wrapCallback(rest))
}
