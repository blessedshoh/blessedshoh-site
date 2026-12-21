# HQ connector

A private remote MCP server that lets Claude (claude.ai and the Claude apps) read and update HQ, the owner's private headquarters at `/admin/hq`. It runs as the Worker `blessedshoh-hq-mcp` at `https://hq-mcp.blessedshoh.dev/mcp` and uses the hub's D1 database through the hub's own HQ code (`../hub/src/lib`). The same rules and the same change log apply as in HQ's pages. Every write is logged as `claude-connector` (`claude-sweep` when the scheduled email sweep makes it), shows as new on HQ's front page, and can be undone there.

**Tools:**

| Tool | Kind | What it does |
| --- | --- | --- |
| `hq_overview` | read | Start here: the Me page, where each area stands, the next 30 days, the latest changes |
| `hq_today` | read | What needs attention today (the Today page) |
| `hq_search` | read | Find items by words, area, type, status and source; words alone also search the pages, the journal and the text of documents |
| `hq_get` | read | One item in full: fields, related items, networking, letters, checklist, firm slots |
| `hq_firms` | read | Firm application limits and slots used |
| `hq_read_page` | read | The Me page or an area's notes page, with its version |
| `hq_list_documents` | read | The owner's documents, each with its newest version and whether it can be read |
| `hq_read_document` | read | The text of a document's version, 20,000 characters at a time |
| `hq_add_item` | write | Add an item |
| `hq_update_item` | write | Change some fields of an item |
| `hq_log_touch` | write | Log a message or chat with a contact (sets the follow-up) |
| `hq_set_stage` | write | Set a contact's networking stage |
| `hq_set_letter` | write | Create or change a recommendation letter |
| `hq_set_requirement` | write | Update the document checklist, and which version was sent |
| `hq_set_firm` | write | Set a firm's application limit |
| `hq_apply_update` | write | Apply an HQ update block, the same format as the Import page (`check_only` to preview) |
| `hq_edit_page` | write | Add to a page, or replace one exact piece of it; refused if the page changed since it was read |
| `hq_set_area` | write | Set an area's status, mood or goal |
| `hq_log` | write | Add a journal entry or a milestone |
| `hq_save_document` | write | Save a text or Markdown document as a new document or a new version; never replaces one |
| `hq_sweep_start` | read | For the scheduled email sweep: which stretch of mail to read next |
| `hq_sweep_done` | write | For the scheduled email sweep: marks that mail as read |

There is no delete tool and no undo tool: undoing is done by the owner, on the site.

**The email sweep** is a scheduled Claude task; its prompt is [docs/hq-sweep.md](../docs/hq-sweep.md). Seven write tools take `sweep: true` from it. Such a change is labelled as the sweep's and held to stricter rules: no repeats, on an existing item only the status and dates, no links, no goals, and no moving an upcoming deadline later.

**Documents.** The files are in the private R2 bucket `blessedshoh-hq-files`; the owner uploads them at `/admin/hq/files`, where the browser takes their text out. The tools read that text, never the file itself. A document the owner marks "store only" still appears with its title, status, dates and notes, but no tool gives its file names, sizes, version notes or text, and none can add a version. Only the site has the switch.

**Sign-in.** The Worker is its own OAuth server (`@cloudflare/workers-oauth-provider`). Claude registers itself and sends the owner to a consent page. The owner then signs in with Cloudflare Access, using an Access for SaaS (OIDC) application and the same email code as the admin. A token is issued only if the email Access confirms equals the `HQ_OWNER_EMAIL` secret. If any setting is missing, nobody gets in.

## Owner setup (once)

Do these from the `site/hq-mcp` folder after the hub's database has migrations 0004 to 0006 and the bucket exists. The connector needs 0005 (areas, pages, journal, history) and 0006 (documents) before it is deployed: its writes fail without them. To make the bucket, switch on R2 in the Cloudflare dashboard, then run `node node_modules/wrangler/bin/wrangler.js r2 bucket create blessedshoh-hq-files`, and leave its public access off.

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
6. **Let Claude save without a prompt each time.** Only chats with the connector turned on can save. claude.ai may ask for approval on every write until the tools are set to always allow, in the connector's settings.
7. **Fill in the Me page.** In a chat with the connector on, paste:

   > Interview me to fill in the Me page in HQ. Ask one question at a time, use my own words, skip anything I don't want to answer, and show me the text before you save it.

After an update that adds or changes tools, open the connector in claude.ai's settings and refresh its tools, then copy the Claude instructions again.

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
