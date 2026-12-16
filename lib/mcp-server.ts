import { createAuditLog } from './audit'
import { TOOLS, ToolInputError } from './mcp-tools'
import type { McpCaller } from './mcp-oauth'

/**
 * Minimal MCP server (JSON-RPC 2.0 over Streamable HTTP, stateless, JSON responses): initialize, ping,
 * tools/list, tools/call. No sessions, no server-initiated messages — every request stands alone.
 */

export const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const
export const SERVER_INFO = { name: 'one-on-one', title: 'One-on-One', version: '1.0.0' }

const INSTRUCTIONS = `One-on-One is the company's app for recurring manager–employee one-on-one meetings.
Use list_meetings for who met whom and status (Done, Pending = passed but not marked complete, Upcoming, Cancelled…),
get_meeting for one meeting's form answers, notes, AI summary and evaluation, get_transcript / search_transcripts for what was said,
list_evaluations for rubric scores and flagged meetings, list_people / list_departments for the org.
Everything is read-only. This is confidential HR data: answer the question asked and avoid repeating personal details that aren't needed.`

export interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
  | { jsonrpc: '2.0'; id: string | number | null; error: { code: number; message: string } }

const ok = (id: JsonRpcRequest['id'], result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id: id ?? null, result })
const fail = (id: JsonRpcRequest['id'], code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

export function toolList() {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }))
}

/** One JSON-RPC message → its response, or null for notifications (no id). */
export async function handleRpc(msg: JsonRpcRequest, caller: McpCaller, now = new Date()): Promise<JsonRpcResponse | null> {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(msg?.id, -32600, 'Invalid Request')
  const isNotification = msg.id === undefined || msg.id === null
  if (isNotification) return null // notifications/initialized, notifications/cancelled… nothing to do

  switch (msg.method) {
    case 'initialize': {
      const asked = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : ''
      const protocolVersion = (SUPPORTED_PROTOCOLS as readonly string[]).includes(asked) ? asked : SUPPORTED_PROTOCOLS[0]
      return ok(msg.id, { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS })
    }
    case 'ping':
      return ok(msg.id, {})
    case 'tools/list':
      return ok(msg.id, { tools: toolList() })
    case 'tools/call': {
      const name = typeof msg.params?.name === 'string' ? msg.params.name : ''
      const tool = TOOLS.find((t) => t.name === name)
      if (!tool) return fail(msg.id, -32602, `Unknown tool: ${name}`)
      const args = (msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {}) as Record<string, unknown>
      await createAuditLog({ userId: caller.id, action: 'EXPORT', entityType: 'ClaudeConnector', entityId: name, details: { tool: name, arguments: args as never } })
      try {
        const result = await tool.run(args, { caller, now })
        return ok(msg.id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: false })
      } catch (err) {
        if (err instanceof ToolInputError) return ok(msg.id, { content: [{ type: 'text', text: err.message }], isError: true })
        console.error(`[mcp] ${name} failed:`, err instanceof Error ? err.message : err)
        return ok(msg.id, { content: [{ type: 'text', text: 'The tool failed. Try again, or narrow the request.' }], isError: true })
      }
    }
    default:
      return fail(msg.id, -32601, `Method not found: ${msg.method}`)
  }
}
