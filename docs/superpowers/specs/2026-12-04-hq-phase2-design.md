# HQ phase 2: design

Date: 2026-12-04. Status: waiting for the owner's approval.

## Why

HQ (`/admin/hq`, phase 1) puts the owner's master's and job-search planning in one place: every item, its dates, a dashboard, a board, a calendar. Phase 2 adds the rest of what both planning exports marked as MVP:

- which documents each program still needs
- who is writing recommendation letters
- networking follow-ups
- application limits per firm
- reminders that reach the owner without opening HQ
- importing a new export from the browser
- drag-and-drop on the board

Success looks like this: one email each morning, plus one Today page, together tell the owner everything due, overdue or waiting on them.

## Goals

1. **Document checklist:** a grid with documents as rows and programs/applications as columns. Each cell holds a requirement and a status.
2. **Referee tracker:** each referee, which programs they write for, and where each letter stands.
3. **Networking CRM:** a stage for every contact, a log of each touch, and a follow-up date set to 7 days after an outgoing touch. One follow-up, then stop.
4. **Firm limits:** applications used against allowed at each firm, with a warning before the last slot goes.
5. **Reminders:** a Today page inside HQ, and a daily email to the owner at 08:00 Shanghai time.
6. **Paste-to-import:** paste or upload an export, preview what will change, then confirm.
7. **Board drag-and-drop:** drag a card to another status column. The status menu stays as the fallback.

## Non-goals (later, or never)

- Alerts timed to the minute (60 or 10 minutes before a chat), Telegram, calendar feeds, browser push.
- Weekly target and checkpoint widgets, response-rate funnels, interview/test prep log, story bank, document versions, essay library, offer comparison, scholarship amounts.
- Time-zone-aware deadline times. Dates stay as whole days in Shanghai time, as in phase 1.

## Anti-goals (failure even if it works)

- **Any HQ data reachable without the admin sign-in.** That includes through email links or the scheduled job. The email carries titles only as far as the owner's own inbox. Its links go to `/admin/hq/...`, which still requires Access.
- **Personal data in the public repo.** This includes the recipient email address. It lives in a Worker secret (`HQ_EMAIL_TO`), not in `wrangler.jsonc`. Tests use made-up names.
- **A re-import that wipes work done in HQ.** Checklist cells, referee letters, CRM stages, touches and firm limits must survive any import.
- **Daily email noise.** No email on a day with nothing to report, and never two digests for the same day.

## Constraints

- **Stack:** Astro 7 SSR on a Cloudflare Worker (`@astrojs/cloudflare` 14). D1 database `blessedshoh-hub`. Admin pattern as in phase 1: pages post back to themselves, input is checked through `lib/validate.ts`, writes are logged to `changes` (area `hq`). Pages are no-store and noindex.
- **D1 free tier:** an import of about 300 rows is far below the daily write limit. The cron job only reads, plus one row a day.
- **Email:** Cloudflare Email Routing `send_email` binding. It can send only to verified addresses on the account. It uses the structured `env.EMAIL.send({ from, to, subject, text, html })` API, so no MIME library is needed. Sender: `hq@blessedshoh.dev`.
- **Scheduled job:** the adapter's default entry exports only `fetch`. A custom `main` (`src/worker.ts`) exports `{ fetch: handle, scheduled }`, using `handle` from `@astrojs/cloudflare/handler`. Cron `0 0 * * *` is 08:00 in Shanghai, which has no daylight saving time.

## Approaches considered

1. **Everything in `hq_items.meta` JSON** (the phase 1 plan's first idea for firm limits). No new tables. Rejected for three reasons:
   - The database can't check stages or statuses.
   - Per-program data (a document's status for program A vs program B) doesn't belong on one item.
   - The importer would need care never to touch `meta`.
2. **Columns on `hq_links`** for the checklist and letters. Rejected: the importer deletes and re-creates a source's links on every run, so this data would be wiped.
3. **Small side tables keyed on `hq_items.id` (chosen).**
   - Documents, referees, contacts and programs stay ordinary HQ items, so they keep appearing in the board, calendar, items and filters.
   - Side tables hold only what phase 2 adds, so the importer never touches them.
   - `ON DELETE CASCADE` cleans up after a deleted item.
   - CHECK constraints guard the value lists, as in phase 1.

## Design

### Data (migration `0004_hq_phase2.sql`)

```
hq_requirements                       -- one checklist cell
  doc_id  -> hq_items(id) CASCADE     -- a document item
  app_id  -> hq_items(id) CASCADE     -- an application/program/scholarship item
  requirement  required | optional | not_needed
  status       missing | drafting | ready | uploaded
  note         TEXT  (e.g. "program template, max 2 pages")
  updated_at
  PRIMARY KEY (doc_id, app_id)

hq_letters                            -- one referee x program letter
  referee_id -> hq_items(id) CASCADE  -- a contact item
  app_id     -> hq_items(id) CASCADE
  status     to_ask | requested | agreed | submitted | declined
  due        YYYY-MM-DD or NULL       -- NULL = use the program's deadline
  requested_on, reminded_on, submitted_on  YYYY-MM-DD or NULL
  note, updated_at
  PRIMARY KEY (referee_id, app_id)

hq_contacts                           -- CRM state for a contact item
  item_id -> hq_items(id) CASCADE PRIMARY KEY
  stage       to_contact | sent | replied | chat_booked | chat_done | referral | no_reply | bounced
  is_referee  0 | 1
  email, linkedin, connection TEXT    -- connection: alum, cold, mutual, etc.
  follow_up   YYYY-MM-DD or NULL      -- next follow-up due
  follow_ups_sent INTEGER DEFAULT 0
  updated_at

hq_touches                            -- contact log
  id, item_id -> hq_items(id) CASCADE
  day YYYY-MM-DD, channel (email | linkedin | call | chat | other), direction (out | in)
  summary, created_at

hq_firms                              -- one row per firm with a limit or rule
  name TEXT PRIMARY KEY COLLATE NOCASE   -- matched against hq_items.organization
  app_limit INTEGER NULL, used_outside INTEGER DEFAULT 0
  sponsorship  yes | no | unknown
  notes, updated_at

hq_digests                            -- one row per sent daily email
  day PRIMARY KEY, sent_at, entries INTEGER
```

**Seeding `hq_contacts`.** The migration creates one row per existing contact item, with the stage mapped from the item's status:

| Item status | Stage |
|---|---|
| idea, researching | to_contact |
| submitted | sent |
| in_progress | replied |
| interview | chat_booked |
| done | chat_done |
| rejected, dropped | no_reply |

The item's `deadline` becomes `follow_up`, but only for stage `sent`. The importer also runs `INSERT OR IGNORE` for contacts it adds, using the same mapping, and pulls `Email:` and `Connection:` out of the details where present. It never updates an existing `hq_contacts` row.

**Checklist cells without a row.** When a document and an application are linked in `hq_links` but have no `hq_requirements` row, the cell shows "required" with the document item's own status (`done` = ready, anything else = missing). Saving the cell creates the row.

**Firm usage.** Used = applications whose `organization` matches the firm name (case-insensitive), with status anywhere from submitted to accepted, or rejected, plus `used_outside`. When used = limit − 1, the firm shows "last slot". When used ≥ limit, it shows "full". Both appear on the firm list, on matching application items and cards, and in the email.

### Pages (all under `/admin/hq`, all behind Access)

- **Today** (`/today`): the digest itself, rendered as a page, with these sections:
  - overdue
  - due today
  - deadline milestones (14/7/3/1 days out)
  - follow-ups due
  - letters to nudge
  - tests waiting
  - last firm slots
  - the Sunday review line on Sundays

  The page also shows when the last email went out, and has a "Send today's email now" button.
- **Documents** (`/documents`):
  - Rows are document items; columns are open application, program and scholarship items that have at least one document linked or one cell saved. Rows and columns follow the usual source and type filters.
  - Each cell is a small form with requirement and status menus that save on change, the same pattern as the board's status menu.
  - Each column header shows "N of M required missing".
  - An "Add column" menu adds any open application.
- **Referees** (`/referees`):
  - One panel per referee: a contact with `is_referee = 1`.
  - A row per program: status menu, due date, and requested/reminded/submitted dates.
  - Quick buttons: "Mark requested", "Reminder sent", "Submitted".
  - "Add referee" either picks an existing contact or creates a new contact item. "Add program" adds a row.
- **Contacts** (`/contacts`):
  - Stage chips with counts, and follow-ups due at the top.
  - A table of contacts with stage, connection, last touch and follow-up date.
  - On the item page of a contact, a CRM panel with:
    - a stage menu
    - a "Log a touch" form (day, channel, direction, summary)
    - quick buttons: "Sent", "Followed up", "Replied", "Chat booked", "Chat done", "Bounced"
- **Touch rules:**
  - An outgoing touch sets `follow_up` to its day + 7.
  - A first follow-up increments `follow_ups_sent`.
  - Once one follow-up has been sent and its date passes with no incoming touch, no further follow-up is asked for. The Today page lists the contact under "Gone quiet" with a one-click "Mark no reply". Nothing changes stage on its own.
  - An incoming touch moves `sent` to `replied` and clears `follow_up`.
- **Firms** (`/firms`): a table of firms with limit, used, slots left, sponsorship and notes, plus an add/edit form. Firm names that appear on applications but have no row are listed as suggestions to add.
- **Import** (`/import`):
  - A textarea and a file input (`.md` or `.json`), parsed with the existing `parseExport`.
  - The preview counts new items, updated items, items skipped because they were edited here, links, and problems.
  - The import runs only after a second "Import" press (the parsed export travels in a hidden field, re-parsed on submit). An "Overwrite my edits" checkbox does the same as the script's `--overwrite`.
  - The run uses `db.batch` with the same statements as the script. `importSql` is refactored to return a list of statements, which the script joins.
  - Logged to `changes`.
- **Board:**
  - Cards become draggable, and columns accept drops. A drop posts the same form the status menu posts, using `fetch` with `Accept: application/json`, which returns 204. The card then moves without a reload; on error it snaps back and shows the error.
  - The menu remains, so keyboard and no-JS use still works.
- **Dashboard:** three new tiles: missing required documents (open programs), letters pending, follow-ups due.
- **Nav tabs:** Today · Dashboard · Board · Calendar · Items · Documents · Referees · Contacts · Firms · Import · + Add item.

### Reminder rules (one function, `buildDigest(db, today)`, used by the page and the email)

| Section | Rule |
|---|---|
| Overdue | Open items (not contacts) with deadline < today. High priority listed in full; others counted with a link. |
| Due today | Open items with deadline = today. |
| Coming up | Open items whose deadline is exactly 14, 7, 3 or 1 days away (the Today page also lists the rest of the next 14 days). |
| Gone quiet | Contacts followed up once whose follow-up date has passed with no reply (Today page only, with "Mark no reply"). |
| Follow-ups | Contacts with stage `sent`/`replied` and `follow_up` ≤ today, not already followed up once. |
| Letters | Letters not submitted/declined whose due (or the program deadline) is ≤ 14 days away. The Today page lists all of them; the email includes a letter only on exactly 14 and 5 days out, and every day once overdue. |
| Tests waiting | Applications in status `test` not updated for 2+ days. |
| Last slots | Firms at limit − 1 that have an open application in idea/researching/in_progress. |
| Sunday | On Sundays, one line: "Weekly review: open the board." |

**Email:**
- **Subject:** `HQ · Fri 4 Dec · 2 overdue, 3 due this week`.
- **Body:** plain text and simple HTML. Each line links to its item in `/admin/hq`.
- **Skipped when** every section is empty, or when `hq_digests` already has today's row. A manual send from the Today page is allowed after the daily one and is not recorded as the daily digest.
- **Sending:** the scheduled handler catches send errors and logs them, so observability shows a failure.

### Setup the owner does once (outside the code)

1. In the Cloudflare dashboard, turn on Email Routing for blessedshoh.dev. The domain has no MX records today, so nothing breaks. Then add and verify the inbox that should receive HQ email.
2. Run `pnpm exec wrangler secret put HQ_EMAIL_TO` from `site/hub` and enter that address.

### Testing

- **Unit (node:test):**
  - the stage mapping and detail parsing
  - the touch rules
  - firm usage
  - `buildDigest` against fixed dates, including the 14/7/3/1 and 14/5 milestones, Sundays, the empty day, and the duplicate day
  - the digest's text and HTML rendering
  - the import preview counts
- **DB layer:** the D1 shim over `node:sqlite` runs migrations 0001–0004 and exercises:
  - checklist defaults and saves
  - letters
  - touches
  - firms
  - re-import leaving side tables intact
  - the contacts seed
- **Browser (local dev with the owner's data):**
  - every new page renders
  - a cell, a letter, a touch and a firm save
  - drag-and-drop moves a card and persists
  - the import preview and run with a real export
  - "Send today's email now": locally Miniflare writes the message to a file instead of sending
  - signed-out requests to every new route redirect to Access (after deploy)

## Left to the builder

- Exact layout and styling, within the phase 1 HQ look (`hq.css`).
- Wording of labels, notices and the email.
- Whether a checklist cell form uses one combined menu or two.
- How "Add column" / "Add program" pickers search long lists.
