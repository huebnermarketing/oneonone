# Claude connector (MCP)

Lets super admins ask Claude about One-on-One data ("whose one-on-one is pending this month?", "summarise what
engineering raised in November", "which meetings were flagged?"). Read-only. Every tool call is audit-logged.

## Connect (once per person)

1. **Claude organization owner** (Team/Enterprise): Organization settings → Connectors → **Add custom connector**
   - Name: `One-on-One`
   - URL: `https://oneonone.wliq.ai/api/mcp`
   - Leave the OAuth client ID / secret empty (the app registers Claude automatically).
2. **Each super admin**: in Claude, Settings → Connectors → One-on-One → **Connect**. A One-on-One window opens:
   sign in with Google (company account) → **Allow**.
3. In a chat, turn the One-on-One connector on (the tools menu) and ask.

Anyone who is not an active **super admin** in One-on-One sees "Admins only" and cannot connect. Demoting or
deactivating someone stops their connection at once (checked on every request). To disconnect, remove the
connector in Claude's settings; tokens can also be revoked at `POST /api/oauth/revoke`.

## What Claude can read

| Tool | What it returns |
|---|---|
| `list_meetings` | Meetings in a date range with status Done / Pending (passed, not marked complete) / In progress / Upcoming / Reschedule pending / Cancelled; filter by status, employee, manager, department |
| `get_meeting` | One meeting: people, time, status, check-in form answers, manager notes, AI summary, key points, sentiment, quality score, evaluation, tasks |
| `get_transcript` | Full transcript of a recorded meeting, speakers named when known |
| `search_transcripts` | Meetings whose transcript mentions a phrase, with snippets |
| `list_evaluations` | Rubric scores, flags and coaching tips from Insights → Evaluation (run evaluations there first) |
| `list_people` / `list_departments` | Active people (name, title, department, manager, role — no emails) and departments |

Dates are read and shown in the connected admin's own time zone.

## How it works

- `/api/mcp` — MCP over Streamable HTTP (stateless JSON-RPC: initialize, ping, tools/list, tools/call).
  `lib/mcp-server.ts`, tools in `lib/mcp-tools.ts`.
- OAuth 2.1 with PKCE (S256) and dynamic client registration, the app is its own authorization server
  (`lib/mcp-oauth.ts`):
  - discovery: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`
    (rewritten in `next.config.js` to `/api/oauth/metadata/*`)
  - `POST /api/oauth/register` — only Claude's callback (`https://claude.ai|claude.com/api/mcp/auth_callback`),
    loopback URLs (Claude Code / Desktop) and exact URLs in `MCP_REDIRECT_URIS` are accepted
  - `/oauth/authorize` — consent page (Google sign-in through the app; HMAC-bound form) → `POST /api/oauth/authorize`
  - `POST /api/oauth/token` — code (5 min, single use) → access token (1 h) + refresh token (30 days, rotated)
  - `POST /api/oauth/revoke`
- Codes and tokens are stored only as SHA-256 hashes (`McpAuthCode`, `McpToken`); the hourly retention job
  removes expired ones.

## Server checklist

- `NEXTAUTH_URL` must be the public https URL (it is the OAuth issuer and the MCP resource).
- Nginx must pass `/.well-known/oauth-*` to the app (the stock `location /` does). If Certbot added its own
  `location /.well-known/` block, keep it limited to `/.well-known/acme-challenge/`.
- Test discovery: `curl https://oneonone.wliq.ai/.well-known/oauth-protected-resource` → JSON with `resource`.
