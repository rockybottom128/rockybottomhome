# Claude connector

Owners can connect Claude to the owner dashboard. This first version only reads. It covers owner dashboard functions, not visitor pages.

## How it works

- Claude's address for the site is `<site>/mcp`. It answers plain JSON to POST, with no session, for MCP 2026-07-28, 2025-11-25 and 2025-06-18.
- An owner adds that address in Claude, signs in with the existing owner login and approves on `/oauth/authorize`. Claude never handles the password.
- Claude identifies itself with a description published on `https://claude.ai`. No other client is accepted, and there is no open registration endpoint. Loopback return addresses, used by Claude Code, match on any port.
- Claude gets its own tokens, stored only as keyed digests. They work only on `/mcp`, and dashboard cookies do not work there.
- Access lasts one hour and renews itself. A connection ends after 30 days without use, or after 90 days at most. It ends at once when an owner removes it on `/owner/claude/`, its owner resets their password, or its owner is removed.
- A renewal token can be repeated for one minute, in case an answer was lost. Later reuse ends the connection.
- The approval covers the scope `dashboard:read`. Tools that change anything must require a new scope, so an existing approval never grows.

## Code

| File | Holds |
| --- | --- |
| `src/server/claude-clients.ts` | Which clients and return addresses are accepted |
| `src/server/claude-connections.ts` | Approval, tokens, renewal, listing and removal |
| `src/server/claude-mcp.ts` | The MCP endpoint, its limit of 120 requests a minute per connection, and error handling |
| `src/server/claude-tools.ts` | The 11 tools, their descriptions and the introduction Claude receives |

Tools call the same server functions as the dashboard. License names, numbers and states are never returned. Visitors' text is returned only as data fields.

## Tests

`tests/claude-connector.test.mjs` covers sign-in refusals, token life, removal, both protocol styles and every tool. `npm run test:auth:isolated` repeats the main path on a real local Worker with a fictional client. That client is accepted only when the site address is loopback and mail is in test mode. When a tool or rule is added, add a check with it.

## Release

1. Publish to shared dev after approval, then connect a real Claude to `https://rockybottomhome-auth-dev.accts-e61.workers.dev/mcp`. Done for 0.7.0.0 on 2026-12-25.
2. Take a production recovery point and apply migration 0016 before 0.7.0.0 goes live.
3. Merge the update that sets `CONNECTOR_ENABLED` to `true` in `wrangler.production.json`, then connect a real Claude to `https://rockybottomhome.com/mcp`.

Setting the variable back to `false` stops all use at once and keeps the stored connections. Cloudflare bot or firewall rules must let Anthropic's servers (`160.79.104.0/21`) reach `/mcp`, `/oauth/token` and `/.well-known/*`; this has not been checked.
