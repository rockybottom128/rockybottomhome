# Claude connector

Owners can connect Claude to the owner dashboard. Claude can read the dashboard and, if the owner approves it, make changes. It covers owner dashboard functions, not visitor pages.

## How it works

- Claude's address for the site is `<site>/mcp`. It answers plain JSON to POST, with no session, for MCP 2026-07-28, 2025-11-25 and 2025-06-18.
- An owner adds that address in Claude, signs in with the existing owner login and approves on `/oauth/authorize`. Claude never handles the password.
- Claude identifies itself with a description published on `https://claude.ai`. No other client is accepted, and there is no open registration endpoint. Loopback return addresses, used by Claude Code, match on any port.
- Claude gets its own tokens, stored only as keyed digests. They work only on `/mcp`, and dashboard cookies do not work there.
- Access lasts one hour and renews itself. A connection ends after 30 days without use, or after 90 days at most. It ends at once when an owner removes it on `/owner/claude/`, its owner resets their password, or its owner is removed.
- A renewal token can be repeated for one minute, in case an answer was lost. Later reuse ends the connection.
- There are two scopes. `dashboard:read` covers the 11 reading tools and `dashboard:write` covers changes. A connection approved for reading only never gains changes: the owner disconnects it in Claude and connects again. A request that names no scope is offered both.

## Changes

- **Direct, because they can be undone:** `add_punch_items`, `update_punch_item`, `add_availability`, `update_availability`, `remove_availability`, `close_conversation`.
- **With a confirmation:** `approve_showing`, `cancel_showing`, `send_visitor_message`, `retry_booking_email`, `send_punch_report`, `set_visitor_booking`, `change_visitor_access`. `preview_action` returns exactly what would happen and a confirmation. It works once, for 10 minutes, for that connection, action and arguments, and for the ID and revision of each record it acts on. Every confirmed tool names those records in `target`, because two records can have identical previews. Anything different is refused with nothing done.
- A confirmation proves that the action matches the preview. It does not prove that a person said yes. These tools are marked destructive so that Claude asks first, unless the owner chose to always allow them.
- **Only in the dashboard:** inviting and removing owners, passwords, recording the outcome of an uncertain email, reports to addresses that are not owners, and removing Claude's connections.
- Changes use the same functions and rate limits as the dashboard, plus a limit of 30 changes a minute per owner.
- `claude_changes` records every change before it is made. An entry that never became `done` has an unclear outcome and is shown that way. A refused change leaves no entry. `/owner/claude/` lists the latest 100 and `get_activity` returns the latest 50. Entries can contain visitor email addresses and cancellation reasons. Nothing deletes them yet.

## Code

| File | Holds |
| --- | --- |
| `src/server/claude-clients.ts` | Which clients and return addresses are accepted |
| `src/server/claude-connections.ts` | Approval, tokens, renewal, listing and removal |
| `src/server/claude-mcp.ts` | The MCP endpoint, its limit of 120 requests a minute per connection, and error handling |
| `src/server/claude-tools.ts` | The 11 reading tools, the list of all tools and the introduction Claude receives |
| `src/server/claude-change-tools.ts` | The 13 tools that change things and `preview_action` |
| `src/server/claude-changes.ts` | The change log and the confirmations |
| `src/server/claude-tool-kit.ts` | Argument checks, refusals and wording shared by all tools |

Tools call the same server functions as the dashboard. License names, numbers and states are never returned. Visitors' text is returned only as data fields.

## Tests

`tests/claude-connector.test.mjs` covers sign-in refusals, token life, removal, both protocol styles, every tool, confirmations and the change log. `npm run test:auth:isolated` repeats the main path on a real local Worker with a fictional client. That client is accepted only when the site address is loopback and mail is in test mode. When a tool or rule is added, add a check with it.

## Release

1. Publish to shared dev after approval, then connect a real Claude to `https://rockybottomhome-auth-dev.accts-e61.workers.dev/mcp`. Done for 0.7.0.0 on 2026-12-25.
2. Take a production recovery point and apply migration 0016 before 0.7.0.0 goes live.
3. Merge the update that sets `CONNECTOR_ENABLED` to `true` in `wrangler.production.json`, then connect a real Claude to `https://rockybottomhome.com/mcp`.

The changes need migration 0017 in the database before the code goes live. Without it, reading still works except `get_activity`, and every change fails before anything is done.

Setting the variable back to `false` stops all use at once and keeps the stored connections. Cloudflare bot or firewall rules must let Anthropic's servers (`160.79.104.0/21`) reach `/mcp`, `/oauth/token` and `/.well-known/*`; this has not been checked.
