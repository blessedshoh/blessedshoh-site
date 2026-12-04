# HQ connector

A private remote MCP server that lets Claude (claude.ai and the Claude apps) read and update HQ, the owner's planner at `/admin/hq`. It runs as the Worker `blessedshoh-hq-mcp` at `https://hq-mcp.blessedshoh.dev/mcp` and uses the hub's D1 database through the hub's own HQ code (`../hub/src/lib`). The same rules and the same change log apply as in HQ's pages. Every write is logged as `claude-connector`.

**Tools:**

| Tool | Kind | What it does |
| --- | --- | --- |
| `hq_today` | read | What needs attention today (the Today page) |
| `hq_search` | read | Find items by words, type, status and source |
| `hq_get` | read | One item in full: fields, related items, networking, letters, checklist, firm slots |
| `hq_firms` | read | Firm application limits and slots used |
| `hq_add_item` | write | Add an item |
| `hq_update_item` | write | Change some fields of an item |
| `hq_log_touch` | write | Log a message or chat with a contact (sets the follow-up) |
| `hq_set_stage` | write | Set a contact's networking stage |
| `hq_set_letter` | write | Create or change a recommendation letter |
| `hq_set_requirement` | write | Update the document checklist |
| `hq_set_firm` | write | Set a firm's application limit |
| `hq_apply_update` | write | Apply an HQ update block, the same format as the Import page (`check_only` to preview) |

There is no delete tool.

**Sign-in.** The Worker is its own OAuth server (`@cloudflare/workers-oauth-provider`). Claude registers itself and sends the owner to a consent page. The owner then signs in with Cloudflare Access, using an Access for SaaS (OIDC) application and the same email code as the admin. A token is issued only if the email Access confirms equals the `HQ_OWNER_EMAIL` secret. If any setting is missing, nobody gets in.

## Owner setup (once)

Do these from the `site/hq-mcp` folder after the hub has migration 0004.

1. **Create the Access for SaaS application.** In Cloudflare Zero Trust, go to Access → Applications → Add an application → SaaS:
   - Application: `HQ connector` (custom), authentication protocol **OIDC**.
   - Redirect URL: `https://hq-mcp.blessedshoh.dev/callback`
   - Scopes: `openid`, `email`. Turn on **PKCE**.
   - Policy: allow only your own email, as for the admin application.
   - Save. Keep the page open: it shows the client ID, client secret, and the authorization, token and key (JWKS) endpoints.
2. **Set the secrets.** Each command asks for the value; paste it from the Access page. The last one is your own email address.

   ```powershell
   node node_modules/wrangler/bin/wrangler.js secret put ACCESS_CLIENT_ID
   node node_modules/wrangler/bin/wrangler.js secret put ACCESS_CLIENT_SECRET
   node node_modules/wrangler/bin/wrangler.js secret put ACCESS_AUTHORIZATION_URL
   node node_modules/wrangler/bin/wrangler.js secret put ACCESS_TOKEN_URL
   node node_modules/wrangler/bin/wrangler.js secret put ACCESS_JWKS_URL
   node node_modules/wrangler/bin/wrangler.js secret put HQ_OWNER_EMAIL
   ```

   If wrangler says the Worker doesn't exist yet, deploy first (step 3), then set the secrets. Until they are set, the sign-in page answers "Not set up yet".
3. **Deploy.** Run `node node_modules/wrangler/bin/wrangler.js deploy`. The first deploy creates the `OAUTH_KV` namespace and the `hq-mcp.blessedshoh.dev` domain.
4. **Connect Claude.** In claude.ai, go to Settings → Connectors → Add custom connector:
   - URL: `https://hq-mcp.blessedshoh.dev/mcp`
   - Connect, press Continue on the consent page, then sign in with your email code.
   - Turn the connector on in the chats or Project where you plan.
5. **Tell Claude when to use it.** Open HQ's Import page, copy the **Claude instructions**, and paste them into the Claude Project's instructions.

## Cutting access

- **To disconnect Claude:** remove the connector in claude.ai.
- **To stop everything at once:** delete the Access for SaaS application (no one can sign in) and run `wrangler delete` on this Worker.

## Development

- Tests: `pnpm test`. They run the tools and the MCP endpoint against a fresh SQLite database with the hub's migrations.
- Types: `pnpm run check`.
- Local run: `node node_modules/wrangler/bin/wrangler.js dev --port 8788 --local-protocol https --persist-to ../hub/.wrangler/state`.
  - This shares the hub's local database.
  - Sign-in can't complete locally, because it needs the real Access application. Put placeholder `ACCESS_*` values and `HQ_OWNER_EMAIL` in a `.dev.vars` file (gitignored) to see the consent page.
  - Discovery (`/.well-known/...`) only answers over https, which is why the command uses `--local-protocol https`.
