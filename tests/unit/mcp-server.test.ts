import { describe, it, expect, vi } from 'vitest'
import { prismaMock } from '../helpers/prisma-mock'
import { handleRpc, toolList } from '@/lib/mcp-server'
import { rangeOf, snippets, TOOLS } from '@/lib/mcp-tools'

const caller = { id: 'u1', name: 'Nishant', role: 'SUPER_ADMIN' as const, timeZone: 'Asia/Kolkata' }
const now = new Date('2026-12-16T10:00:00Z')
const rpc = (method: string, params?: Record<string, unknown>, id: number | null = 1) => handleRpc({ jsonrpc: '2.0', id, method, params }, caller, now)

describe('MCP protocol', () => {
  it('initialize negotiates the version and announces tools', async () => {
    const r = (await rpc('initialize', { protocolVersion: '2025-03-26' })) as { result: Record<string, unknown> }
    expect(r.result).toMatchObject({ protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'one-on-one' } })
    const r2 = (await rpc('initialize', { protocolVersion: '1999-01-01' })) as { result: { protocolVersion: string } }
    expect(r2.result.protocolVersion).toBe('2025-06-18')
  })
  it('notifications get no response; unknown methods and bad messages are errors', async () => {
    expect(await rpc('notifications/initialized', undefined, null)).toBeNull()
    expect(await rpc('resources/list')).toMatchObject({ error: { code: -32601 } })
    expect(await handleRpc({ id: 1, method: 'ping' }, caller)).toMatchObject({ error: { code: -32600 } })
    expect(await rpc('ping')).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
  })
  it('lists read-only tools with schemas', async () => {
    const tools = toolList()
    expect(tools.map((t) => t.name)).toEqual(['list_meetings', 'get_meeting', 'get_transcript', 'search_transcripts', 'list_evaluations', 'list_people', 'list_departments'])
    expect(tools.every((t) => t.annotations.readOnlyHint && (t.inputSchema as { type: string }).type === 'object')).toBe(true)
  })
  it('tools/call audits, returns text content, and reports input errors as tool errors', async () => {
    prismaMock.meeting.findUnique.mockResolvedValue(null)
    const r = (await rpc('tools/call', { name: 'get_meeting', arguments: { meeting_id: 'nope' } })) as { result: { isError: boolean; content: { text: string }[] } }
    expect(r.result).toMatchObject({ isError: true, content: [{ type: 'text', text: 'No meeting with that id' }] })
    expect(prismaMock.auditLog.create.mock.calls[0][0].data).toMatchObject({ userId: 'u1', action: 'EXPORT', entityType: 'ClaudeConnector', entityId: 'get_meeting' })
    expect(await rpc('tools/call', { name: 'drop_tables' })).toMatchObject({ error: { code: -32602 } })
  })
  it('unexpected failures do not leak details', async () => {
    prismaMock.department.findMany.mockRejectedValue(new Error('connection string postgres://secret'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = (await rpc('tools/call', { name: 'list_departments', arguments: {} })) as { result: { isError: boolean; content: { text: string }[] } }
    expect(r.result.isError).toBe(true)
    expect(r.result.content[0].text).not.toContain('secret')
  })
})

describe('tools', () => {
  const run = (name: string, args: Record<string, unknown>) => TOOLS.find((t) => t.name === name)!.run(args, { caller, now })

  it('rangeOf: defaults, validation, one-year cap', () => {
    const r = rangeOf({}, 'Asia/Kolkata', now, 30, 30)
    expect([r.from, r.to]).toEqual(['2026-11-16', '2027-01-15'])
    expect(() => rangeOf({ from: '2026-12-10', to: '2026-12-01' }, 'UTC', now)).toThrow('on or before')
    expect(() => rangeOf({ from: '2025-01-01', to: '2026-12-01' }, 'UTC', now)).toThrow('one year')
    expect(() => rangeOf({ from: '12/01/2026' }, 'UTC', now)).toThrow('YYYY-MM-DD')
  })

  it('list_meetings filters by computed status and names', async () => {
    const base = { durationMinutes: 15, rescheduleDate: null, formSubmittedAt: null, recurringScheduleId: null, meetingType: 'IN_PERSON', employee: { name: 'Asha', title: 'Dev', department: { name: 'SaaS' } }, reporter: { name: 'Ravi' }, recording: null }
    prismaMock.meeting.findMany.mockResolvedValue([
      { ...base, id: 'past', status: 'SCHEDULED', meetingDate: new Date('2026-12-10T05:00:00Z') },
      { ...base, id: 'future', status: 'SCHEDULED', meetingDate: new Date('2026-12-20T05:00:00Z') },
    ])
    const res = (await run('list_meetings', { status: 'Pending', manager: 'ravi' })) as { total: number; meetings: { id: string; status: string }[] }
    expect(res.total).toBe(1)
    expect(res.meetings[0]).toMatchObject({ id: 'past', status: 'Pending', manager: 'Ravi' })
    const where = prismaMock.meeting.findMany.mock.calls[0][0].where
    expect(where.AND).toContainEqual({ reporter: { name: { contains: 'ravi', mode: 'insensitive' } } })
    expect(where.AND).toContainEqual({ status: { in: ['SCHEDULED', 'PROPOSED'] } })
    await expect(run('list_meetings', { status: 'Late' })).rejects.toThrow('status must be one of')
  })

  it('list_people never returns emails', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ name: 'Asha', title: 'Dev', role: 'EMPLOYEE', department: { name: 'SaaS' }, reportsTo: { name: 'Ravi' } }])
    const res = (await run('list_people', {})) as { people: Record<string, unknown>[] }
    expect(res.people[0]).toEqual({ name: 'Asha', jobTitle: 'Dev', department: 'SaaS', manager: 'Ravi', role: 'EMPLOYEE' })
    expect(prismaMock.user.findMany.mock.calls[0][0].select).not.toHaveProperty('email')
  })

  it('snippets around each match', () => {
    const text = 'aaa budget bbb ' + 'x'.repeat(400) + ' Budget again'
    const s = snippets(text, 'budget', 3, 5)
    expect(s).toHaveLength(2)
    expect(s[0]).toBe('aaa budget bbb…')
    expect(s[1]).toBe('…xxxx Budget agai…')
  })
})
