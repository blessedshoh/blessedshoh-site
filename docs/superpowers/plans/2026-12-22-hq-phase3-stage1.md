# HQ phase 3, stage 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn HQ from a career planner into a whole-life HQ with areas, a Me page, a "where I stand" front page, undo for everything Claude saves, and a weekly email.

**Architecture:** One additive D1 migration adds areas, pages, a journal and a history. SQLite triggers record the before and after of every changed row while a write runs inside `record()`, so undo covers every write path without per-function snapshots. The hub pages and the connector keep sharing `hub/src/lib`.

**Tech Stack:** Astro 7 on Cloudflare Workers, D1 (SQLite), TypeScript, zod, `@modelcontextprotocol/sdk`, `node --test` with `hub/tests/d1-shim.mjs`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-22-hq-phase3-design.md` (stage 1)

## Global Constraints

- Work on branch `hq-phase3` in the `site` repo. Use `pnpm`, never `npm`.
- **The owner's explicit OK before each merge, push, remote migration or deploy.** No task here does any of them.
- The repo is public: no real people, firms, programs or email addresses in code, tests, docs or commits. Use names like "Example Bank" and "Jane Example".
- The migration only adds. Never rebuild `hq_items`; no new item types or statuses.
- D1 allows at most 32 arguments per SQL function and 100 bound values per query. Node's SQLite and Wrangler's local database don't enforce the argument limit (33 worked locally), so a test must.
- Every existing connector tool keeps its name and inputs. No connector tool can delete or undo.
- Existing addresses keep working: `/admin/hq/board`, `/documents`, `/referees`, `/contacts`, `/firms`, `/calendar`, `/today`, `/items`, `/import`.
- Days are whole days in Shanghai time. `datetime('now')` columns are UTC.
- Areas: `career` "Career", `projects` "Projects", `people` "People", `health` "Health". Moods: `good`, `steady`, `stuck`, `waiting`, `unset`.
- A status is old when it is more than 30 days old. An overdue item is out of date when it is more than 30 days late. Alerts go 3 days and 1 day before. History is kept 180 days. A page body holds up to 50,000 characters.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. **Undoing an item Claude created after something was added to it** (a touch, a letter): refused, and nothing is lost. Task 3.
2. **HTML or a `javascript:` link in a page or journal entry** (Claude may have copied it from an email): shown as plain text. Task 5.
3. **Claude saves something while the owner is reading, then "Mark all seen" is pressed:** the new entry stays new. Task 3.
4. **A brand-new HQ with nothing filled in:** the front page, `hq_overview` and the weekly email say so plainly, with no `null`, `undefined` or `NaN`. Tasks 6, 7, 8.
5. **A status saved late in the evening UTC:** its age counts from the Shanghai day, not the UTC day. Task 6.

## Files

| File | Responsibility |
|---|---|
| `hub/migrations/0005_hq_areas.sql` | New tables, `hq_items.area`, seeds, triggers |
| `hub/src/lib/hq-history.ts` | `record`, undo, listing, seen marker, pruning, trigger SQL |
| `hub/src/lib/hq-areas.ts` | Areas, journal, facts, front-page data |
| `hub/src/lib/hq-pages.ts` | Me and notes pages, safe rendering |
| `hub/src/lib/hq-email.ts` | Weekly email and alerts (moved out of `hq-digest.ts`) |
| `hub/src/lib/hq-digest.ts` | Today's lists only |
| `hub/src/lib/hq.ts`, `hq-db.ts`, `hq-track.ts`, `hq-update.ts` | Area on items; writes go through `record` |
| `hq-mcp/src/tools.ts`, `mcp.ts` | Five new tools, `area` on existing ones |
| `hub/src/pages/admin/hq/{index,career,[area],recent}.astro`, `pages/[slug].astro` | Pages |
| `hub/src/components/{HqNav,HqAreaHead,HqChanges}.astro` | Navigation, area heading, list of changes with Undo |

Tests: `hub/tests/hq-history.test.mjs`, `hq-areas.test.mjs`, `hq-pages.test.mjs`, `hq-email.test.mjs` are new. Run one with `node --test tests/<file>` from `hub/`; `pnpm test` runs them all.

---

### Task 1: Tables, triggers and `record()`

**Files:**
- Create: `hub/migrations/0005_hq_areas.sql`, `hub/src/lib/hq-history.ts`, `hub/tests/hq-history.test.mjs`

**Interfaces:**
- Produces:
  - `HISTORY_TABLES: Record<string, { key: string[]; columns: string[] }>`, parents first: `hq_areas, hq_items, hq_contacts, hq_touches, hq_letters, hq_requirements, hq_firms, hq_links, hq_pages, hq_journal`
  - `historyTriggersSql(): string`
  - `viaOf(who: string): "chat" | "sweep" | "site"`: `claude-connector` is chat, `claude-sweep` is sweep, anything else is site
  - `record(db: D1Database, who: string, summary: string, statements: D1PreparedStatement[], opts?: { batch?: string; log?: boolean }): Promise<D1Result[]>`: returns the results of `statements` only

**Schema** (column order matters; it is the order in `HISTORY_TABLES`):

```sql
CREATE TABLE hq_areas (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
  goal TEXT NOT NULL DEFAULT '', status_line TEXT NOT NULL DEFAULT '',
  mood TEXT NOT NULL DEFAULT 'unset' CHECK (mood IN ('good', 'steady', 'stuck', 'waiting', 'unset')),
  status_at TEXT, archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
);
ALTER TABLE hq_items ADD COLUMN area TEXT NOT NULL DEFAULT 'career';
CREATE TABLE hq_pages (
  slug TEXT PRIMARY KEY, area TEXT REFERENCES hq_areas (id), title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE hq_journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL /* same GLOB check as hq_touches.day */,
  area TEXT NOT NULL REFERENCES hq_areas (id), text TEXT NOT NULL,
  milestone INTEGER NOT NULL DEFAULT 0 CHECK (milestone IN (0, 1)),
  item_id INTEGER REFERENCES hq_items (id) ON DELETE SET NULL,
  who TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE hq_history (              -- one change, as the owner sees it
  id INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL DEFAULT (datetime('now')), who TEXT NOT NULL,
  via TEXT NOT NULL CHECK (via IN ('chat', 'sweep', 'site')),
  area TEXT, summary TEXT NOT NULL, undone_at TEXT
);
CREATE TABLE hq_history_rows (         -- each database row it changed
  id INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT NOT NULL,
  tbl TEXT NOT NULL, key TEXT NOT NULL, before TEXT, after TEXT
);
CREATE TABLE hq_state (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
```

Indexes: `hq_items(area)`, `hq_journal(area, day)`, `hq_history(at)`, `hq_history_rows(batch)`.

Seeds: the four areas in the order above, positions 1 to 4; `UPDATE hq_items SET area = 'projects' WHERE type IN ('project', 'skill')`; one empty page per area (slug = area id, title "Career notes" and so on); and page `me`, area NULL, title "Me", with this body:

```
## Who I am

## What I've done

## What I want next

## What matters in a program or job

## Limits: money, place, timing

## How I like to work with Claude
```

**Triggers.** Three per table in `HISTORY_TABLES`, placed after the seeds. They store rows as `json_array` in column order, because `json_object` on `hq_items` would need 46 arguments:

```sql
CREATE TRIGGER hq_items_history_update AFTER UPDATE ON hq_items
WHEN (SELECT value FROM hq_state WHERE key = 'recording') != ''
BEGIN
  INSERT INTO hq_history_rows (batch, tbl, key, before, after)
  VALUES ((SELECT value FROM hq_state WHERE key = 'recording'), 'hq_items', json_array(OLD.id), json_array(OLD.id, OLD.source /* … */), json_array(NEW.id, NEW.source /* … */));
END;
```

Insert has `before` NULL and `key` from NEW; delete has `after` NULL.

**`record()`** runs one `db.batch`, so a failed write leaves no half-open recording:

1. insert the `hq_history` row (on a repeated `batch`, update its summary);
2. set `hq_state.recording` to the batch id (`crypto.randomUUID()` unless given);
3. the caller's statements;
4. set `recording` to `''`;
5. fill `hq_history.area`: the changed row's own `area`; else the area of the item it belongs to (`item_id`, `referee_id`, `doc_id`, `from_item`); else `career` for a firm; NULL for the Me page;
6. delete the `hq_history` row if the batch recorded no rows;
7. `logStatement(db, who, "hq", summary)` unless `log` is false.

- [ ] **Step 1: Write the failing tests** in `hub/tests/hq-history.test.mjs`:

```js
test("the migration's triggers are the ones the code describes", () => {
  assert.ok(migration("0005_hq_areas.sql").replace(/\r\n/g, "\n").includes(historyTriggersSql()));
});
test("every table's recorded columns are its real columns, within D1's 32 arguments", () => {
  const { raw } = freshDb();
  for (const [table, t] of Object.entries(HISTORY_TABLES)) {
    assert.deepEqual(t.columns, raw.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    assert.ok(t.columns.length <= 32, table);
  }
});
test("record stores before and after, who and how, and logs the change", …);
  // update an item's title through record(db, "claude-connector", "Edited", [...]):
  // one hq_history row { via: "chat", area: "career", summary: "Edited" }; one hq_history_rows row whose
  // before/after differ in title; one `changes` line; hq_state recording is ''
test("an insert has no before, a delete has no after, and a cascade is recorded too", …);
  // deleting a contact item with one touch records hq_items, hq_contacts and hq_touches rows
test("writes outside record leave no history", …);          // raw UPDATE: 0 rows in hq_history_rows
test("a failed batch leaves nothing behind and recording off", …);
test("a write that changes no row leaves no history entry", …);
test("the seeds: four areas, the Me page, and projects and skills moved", …);
  // apply migrations 0001 to 0004, insert one 'skill' and one 'goal' item, then apply 0005:
  // areas are 'projects' and 'career'
```

- [ ] **Step 2:** Run `node --test tests/hq-history.test.mjs`. Expected: fails, module not found.
- [ ] **Step 3:** Write `hq-history.ts` and the migration. Paste the output of `historyTriggersSql()` into the migration.
- [ ] **Step 4:** Run it again. Expected: `fail 0`.
- [ ] **Step 5:** Check that Wrangler can apply triggers: `pnpm exec wrangler d1 migrations apply blessedshoh-hub --local --persist-to <scratch folder>` from `hub/`. Expected: all five migrations applied. Use a scratch folder, because the default one holds the owner's real data.
- [ ] **Step 6:** Commit: `HQ phase 3: tables for areas, pages and journal, and a recorded history`.

---

### Task 2: Every write goes through `record()`

**Files:**
- Modify: `hub/src/lib/hq-db.ts` (`saveItem`, `setStatus`, `deleteItem`), `hub/src/lib/hq-track.ts` (`saveCell`, `saveLetter`, `markReferee`, `addReferee`, `logTouch`, `setStage`, `saveContactInfo`, `saveFirm`, `deleteFirm`, `deleteLetter`), `hub/src/lib/hq-update.ts` (`applyUpdate`, `applyImport`)
- Test: `hub/tests/hq-history.test.mjs`

**Interfaces:**
- Consumes: `record`, `viaOf`
- Produces: no signature changes. Also `noteChange(db, who, summary): D1PreparedStatement` in `hq-history.ts`: an `hq_history` row without rows, so it can't be undone.

- [ ] **Step 1: Write the failing tests:**

```js
test("every HQ write leaves one history entry", async () => { … });
  // table-driven over the 14 write functions above other than applyImport, each run once on a seeded database:
  // exactly one new hq_history row, with at least one hq_history_rows row
test("an update block with items and touches is one entry", …);   // applyUpdate runs two batches, one shared `batch`
test("an import is one entry without rows", …);
```

- [ ] **Step 2:** Run it. Expected: the new tests fail with 0 history entries.
- [ ] **Step 3:** Replace each `db.batch([... , logStatement(...)])` with `record(db, who, summary, [...])`, keeping the summaries.
  - `addReferee` writes twice today. Make it one `record`, with the contact row inserted by `SELECT id FROM hq_items WHERE source = 'manual' AND ext_id = ?`.
  - `applyUpdate` passes one `batch` to both calls, and `log: false` on the first.
  - `applyImport` keeps its own batch and adds `noteChange`.
- [ ] **Step 4:** Run `pnpm test` in `hub/` and in `hq-mcp/`. Expected: `fail 0` in both, with no existing test changed.
- [ ] **Step 5:** Commit: `HQ: record every write, so it can be undone`.

---

### Task 3: Undo, the review list, seen marker, pruning

**Files:**
- Modify: `hub/src/lib/hq-history.ts`
- Test: `hub/tests/hq-history.test.mjs`

**Interfaces:**
- Produces:
  - `interface Change { id: number; batch: string; at: string; who: string; via: "chat" | "sweep" | "site"; area: string | null; summary: string; detail: string; undone_at: string | null; undoable: boolean }`. `detail` is the text of a journal entry in the change (first 200 characters), else `""`.
  - `listChanges(db, opts: { unseen?: boolean; since?: string; limit?: number }): Promise<Change[]>`: newest first, default limit 100. `unseen` means `via != 'site'`, not undone, and id above the seen marker.
  - `markSeen(db, upTo: number): Promise<void>`: stores `hq_state.seen`; never moves backwards.
  - `undoChange(db, who: string, batch: string): Promise<void>`: throws `Invalid`
  - `pruneHistory(db, today: string): Promise<number>`

**Undo rules:**

1. Collapse the batch's rows per (`tbl`, `key`): the first `before` and the last `after`.
2. Compare each current row with `after`, ignoring `updated_at`, `edited_at` and `imported_at`. Any difference: throw `Invalid("This changed again since, so it can't be undone here. Open it to compare.")`, and the page shows both versions.
3. If undoing would delete an item or an area, look for rows that point to it and aren't in this batch (for an area, also items whose `area` is its id, which has no foreign key). If there are any: throw `Invalid("Something was added to this since, so undoing it would lose that too.")`.
4. Write through `record(db, who, 'Undid: <summary>', …)`: inserts and updates in `HISTORY_TABLES` order, then deletes in reverse order. **Never use `INSERT OR REPLACE`:** it deletes the old row first, and the cascade would take its touches and letters.
5. Set `undone_at`. A change already undone, or without rows, throws `Invalid`.

- [ ] **Step 1: Write the failing tests:**

```js
test("undoing an edit puts every field back, timestamps included", …);
test("undoing a deletion brings back the item with its touches, letters, cells and links", …);
test("undo is refused when the record changed since, and nothing is written", …);
test("undoing a created item is refused once something was added to it", …);
  // connector adds a contact; the site logs a touch on it; undoChange rejects; the contact and touch are still there
test("an update block is undone as a whole", …);
test("a change can't be undone twice", …);
test("mark all seen covers only what was on the page", async () => {
  // two chat changes, the newest id is n; a third arrives; markSeen(db, n)
  // listChanges({ unseen: true }) returns only the third
});
test("site edits are listed but never unseen", …);
test("history older than 180 days is pruned with its rows; 180 days exactly stays", …);
```

- [ ] **Step 2:** Run. Expected: fails, `undoChange` is not exported.
- [ ] **Step 3:** Implement the four functions.
- [ ] **Step 4:** Run. Expected: `fail 0`.
- [ ] **Step 5:** Commit: `HQ: undo a change, unless something depends on it`.

---

### Task 4: Items have an area

**Files:**
- Modify: `hub/src/lib/hq.ts`, `hq-db.ts`, `hq-track.ts`, `hq-update.ts`
- Test: `hub/tests/hq-areas.test.mjs` (new), `hub/tests/hq-update.test.mjs`

**Interfaces:**
- Produces:
  - `ItemInput.area?: string` (undefined: leave as it is, or `career` for a new item); `HqItem.area: string`
  - `Filters.areas?: string[]`, from `?area=`, kept by `filterQuery`, applied by `filterWhere`
  - `AREA_ID = /^[a-z][a-z0-9-]{0,39}$/`
  - `applyTouch(s, t, followUps = true)`: with `false`, stages move as before but `follow_up` stays null

- [ ] **Step 1: Write the failing tests:**

```js
test("an item keeps its area unless one is given; an unknown area is refused", …);
  // saveItem with area "health", then without area: still "health"; area "nowhere" rejects /no area "nowhere"/
test("items filter by area, and links keep the filter", …);
test("a chat logged with a contact outside career sets no follow-up", …);
  // contact in area "people": logTouch out → stage "sent", follow_up null; the same in career → a week later
test("moving a contact out of career clears its follow-up", …);
test("an import leaves areas, pages, journal and history alone", …);
  // item moved to "projects", a page edited, one journal entry; importing with overwrite: true changes none of them
test("an update block can place a new item in an area, but not move an existing one", …);
  // problem text: 'item <id>: its area can only be changed in HQ or with hq_update_item'
```

- [ ] **Step 2:** Run. Expected: fail.
- [ ] **Step 3:** Implement. `saveItem` updates with `area = COALESCE(?, area)` and checks the area exists and isn't archived. `applyUpdate` uses the same follow-up rule as `logTouch`.
- [ ] **Step 4:** Run `pnpm test` in `hub/`. Expected: `fail 0`.
- [ ] **Step 5:** Commit: `HQ: items belong to an area; follow-ups only for career contacts`.

---

### Task 5: Areas, journal and pages

**Files:**
- Create: `hub/src/lib/hq-areas.ts`, `hub/src/lib/hq-pages.ts`, `hub/tests/hq-pages.test.mjs`
- Test: `hub/tests/hq-areas.test.mjs`

**Interfaces:**
- Produces, in `hq-areas.ts`:
  - `interface Area { id: string; name: string; position: number; goal: string; status_line: string; mood: Mood; status_at: string | null; archived: number }`
  - `listAreas(db, all = false): Promise<Area[]>` (by position; `all` includes archived)
  - `addArea(db, who, name: string): Promise<string>`: makes the id from the name, adds its notes page. Refuses a taken id, and ids that are HQ addresses: `today, board, calendar, items, documents, files, referees, contacts, firms, import, recent, pages, timeline, me`.
  - `setArea(db, who, id, patch: { name?: string; goal?: string; status_line?: string; mood?: Mood; archived?: boolean }): Promise<void>`: `status_at` changes only when `status_line` is given (corrected after the final review: a mood alone made an old sentence look current). Limits: status 300 characters, goal 500, name 60. Career can't be archived.
  - `interface JournalEntry { id: number; day: string; area: string; text: string; milestone: number; item_id: number | null; who: string }`
  - `addJournal(db, who, p: { area: string; text: string; day: string; milestone: boolean; item_id?: number | null }): Promise<number>`: 1 to 2,000 characters; a future day only for a milestone
  - `deleteJournal(db, who, id): Promise<void>`, `listJournal(db, opts: { area?: string; q?: string; limit?: number }): Promise<JournalEntry[]>`
- Produces, in `hq-pages.ts`:
  - `interface Page { slug: string; area: string | null; title: string; body: string; version: number; updated_at: string }`
  - `getPage(db, slug): Promise<Page | null>`, `searchPages(db, q): Promise<Page[]>`
  - `savePage(db, who, slug, version: number, body: string): Promise<number>`: returns the new version
  - `editBody(body: string, edit: { append: string } | { old_text: string; new_text: string }): string`
  - `renderNotes(markdown: string): string`: HTML for headings, lists, paragraphs, `**bold**` and `[text](https://…)` only; everything else is escaped text

Journal and page summaries must not contain their text, because summaries go into the weekly email: `Added a journal entry to Health`, `Added a milestone to Health`, `Edited the Me page`, `Edited Career notes`.

- [ ] **Step 1: Write the failing tests:**

```js
test("a status gets a new date; a goal alone doesn't", …);
test("a new area comes with a notes page; a reserved or taken name is refused", …);   // "Board" and "Health"
test("a future day needs a milestone", …);
test("journal and page summaries never contain the text", …);
test("two edits from the same version: the second is refused", …);
  // savePage(…, 1, "a") → 2; savePage(…, 1, "b") rejects /changed since you read it \(now version 2\)/; the body is "a"
test("a replacement must match exactly once", …);   // 0 matches and 2 matches each reject, naming the count
test("a page over 50,000 characters is refused", …);
test("notes render safely", () => {
  assert.equal(renderNotes("<script>x</script>"), "<p>&lt;script&gt;x&lt;/script&gt;</p>");
  assert.doesNotMatch(renderNotes("[a](javascript:alert(1))"), /<a /);
  assert.equal(renderNotes("## Hi\n\n- one\n- **two**"), "<h2>Hi</h2><ul><li>one</li><li><strong>two</strong></li></ul>");
});
```

- [ ] **Step 2:** Run. Expected: fail.
- [ ] **Step 3:** Implement. `savePage` puts `AND version = ?` in the UPDATE itself and checks the result changed a row, so two saves at once can't both win.
- [ ] **Step 4:** Run. Expected: `fail 0`.
- [ ] **Step 5:** Commit: `HQ: areas with a status, a journal, and the Me and notes pages`.

---

### Task 6: What the front page knows

**Files:**
- Modify: `hub/src/lib/hq-areas.ts`, `hub/src/lib/hq-digest.ts`
- Test: `hub/tests/hq-areas.test.mjs`, `hub/tests/hq-digest.test.mjs`

**Interfaces:**
- Produces:
  - `shanghaiDay(utc: string): string` in `hq.ts`: `"2026-12-20 17:00:00"` gives `"2026-12-21"`
  - `interface AreaCard extends Area { ageDays: number | null; old: boolean; facts: string }`: `old` is true with no status, or one more than 30 days old
  - `areaCards(db, today): Promise<AreaCard[]>`
  - `nextDates(db, today, days = 30): Promise<DateEntry[]>`: the dashboard's "coming up" rule, across all areas
  - `Digest.outOfDate: DigestEntry[]`: overdue by more than 30 days; `overdue` keeps the rest
  - `needsYou(d: Digest): number`: overdue + due today + coming up within 7 days + follow-ups due

`facts` joins only the parts that aren't zero with ` · `, or says `nothing recorded yet`:

| Area | Parts |
|---|---|
| career | `3 waiting` (applications, programs and scholarships at `submitted`), `1 interview` (`test` or `interview`), `1 offer`, `next: <title>, 5 Jan` (nearest open deadline) |
| people | `12 contacts`, `2 spoken to this month` (contacts with a touch), `last entry 6 Dec` |
| others | `1 milestone this month`, `next: <title>, 5 Jan`, `last entry 6 Dec` |

- [ ] **Step 1: Write the failing tests:**

```js
test("a status is old after 30 days, counted from the Shanghai day it was written", …);
  // status_at "2026-11-20 17:00:00" is 21 Nov in Shanghai: on 2026-12-21 it is 30 days, not old; on 2026-12-22 it is old
test("facts count what is there and leave out zeros", …);
test("a new HQ has honest cards", …);
  // every facts is "nothing recorded yet", old is true, and JSON.stringify(cards) has no NaN or undefined
test("30 days overdue still needs you; 31 days is out of date", …);
  // today 2026-12-31: deadlines 2026-12-01 and 2026-11-30 → overdue has the first, outOfDate the second, needsYou is 1
```

- [ ] **Step 2:** Run. Expected: fail.
- [ ] **Step 3:** Implement. Add `["outOfDate", "Probably out of date"]` as the last entry of `SECTIONS`.
- [ ] **Step 4:** Run `pnpm test` in `hub/`. Expected: `fail 0`.
- [ ] **Step 5:** Commit: `HQ: where each area stands, and what really needs you`.

---

### Task 7: The weekly email and alerts

**Files:**
- Create: `hub/src/lib/hq-email.ts`, `hub/tests/hq-email.test.mjs`
- Modify: `hub/src/lib/hq-digest.ts` (remove `inEmail`, `isEmpty`, `digestSubject`, `digestText`, `digestHtml`, `sendDigest`, `lastDigest`, `DigestEnv`, `sunday`; keep `HQ_BASE`), `hub/src/worker.ts`, `hub/wrangler.jsonc` (comments only), `hub/src/pages/admin/hq/today.astro` (imports, hints, button text "Send the weekly email now"), `hq-mcp/src/tools.ts` (the Sunday line in `hq_today` goes), `hub/tests/hq-digest.test.mjs`

**Interfaces:**
- Produces:
  - `interface HqEmail { kind: "weekly" | "alert"; subject: string; text: string; html: string }`
  - `buildEmail(db, today: string, opts?: { weekly?: boolean }): Promise<HqEmail | null>`: weekly on a Sunday or when asked, an alert when there is one, else null
  - `sendHqEmail(env: HqEmailEnv, today, opts: { manual: boolean }): Promise<"sent" | "empty" | "already" | "not-configured">`: keeps today's claim-the-day and give-back behaviour; a manual send is always the weekly email
  - `lastEmail(db)` (was `lastDigest`)

Rules:
- **An alert item** is an open item of type `application`, `program`, `scholarship`, `exam` or `deadline`, not low priority, due in exactly 3 days or 1 day.
- **Alert subject:** `HQ · Example MSc closes in 3 days`, or `HQ · 2 deadlines close soon`.
- **Weekly subject:** `HQ · your week · 27 Dec`.
- **Weekly body, in order:** alerts if any; each area's name, mood and status (an old one as `no recent status`) with its facts; what Claude added in the last 7 days (summaries, at most 20, then `and 5 more`); the next 30 days; the link to `/admin/hq`.
- The scheduled run calls `pruneHistory` on Sundays after the email, and a failure in either is logged without stopping the other.

- [ ] **Step 1: Write the failing tests:**

```js
test("alerts go 3 days and 1 day before, for things that close, unless low priority", …);
  // Friday 2026-12-04: due 5 Dec and 7 Dec alert; 6, 8 and 11 Dec don't; a task, a low-priority and a submitted one don't
test("a quiet weekday sends nothing", …);
test("Sunday always sends, even from an empty HQ, and says so plainly", …);
  // 2026-12-06: kind "weekly"; no null, undefined or NaN in text or html
test("a deadline on Sunday joins the weekly email instead of a second one", …);
  // one EMAIL.send call; the alert comes before the first area; a second run returns "already"
test("the weekly email never carries journal or page text", …);
test("an undone change is not in the week's list", …);
test("names are escaped in the html", …);
```

Move the two existing tests about sending once a day and retrying a failed send here, on the new function. Delete the digest tests about email milestones; keep those about what Today lists.

- [ ] **Step 2:** Run. Expected: fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `pnpm test` in `hub/` and `hq-mcp/`, then `pnpm build` in `hub/`. Expected: `fail 0` and a clean build.
- [ ] **Step 5:** Commit: `HQ: one weekly email and deadline alerts, instead of a daily one`.

---

### Task 8: The connector

**Files:**
- Modify: `hq-mcp/src/tools.ts`, `hq-mcp/src/mcp.ts`
- Test: `hq-mcp/tests/tools.test.mjs`

**Interfaces:**
- Consumes: everything produced by Tasks 3 to 6
- Produces these tools, `hq_overview` first in the list:

| Tool | Input | Write |
|---|---|---|
| `hq_overview` | none | no |
| `hq_read_page` | `page` (`me` or an area id) | no |
| `hq_edit_page` | `page`, `version`, and either `append` or both `old_text` and `new_text` | yes |
| `hq_set_area` | `area`, `status?`, `mood?`, `goal?` | yes |
| `hq_log` | `area`, `text`, `day?` (default today), `milestone?`, `item?` | yes |

- `hq_overview` returns the Me page (first 8,000 characters, then how to read the rest), one line per area, the next 30 days, and the last 10 changes. An empty Me page says `The Me page is still empty. Offer to interview the owner and write it.`
- `hq_add_item`, `hq_update_item` and `hq_search` accept `area`. With a query and no type, status or source filter, `hq_search` also lists matching pages and journal entries.
- `hq_get` shows the item's area.
- `INSTRUCTIONS` in `mcp.ts` carries the six rules listed under "Connector" in the spec, plus the existing "Never invent dates" and "Nothing can be deleted from here".

- [ ] **Step 1: Write the failing tests:**

```js
test("the seventeen tools are there, the write ones are marked, and none can delete or undo", …);
test("overview answers who and where in one call", …);
  // Me text, all four area names, the next deadline and the last change all appear
test("overview of an empty HQ says what is missing", …);     // no null, undefined or NaN
test("a page is edited from the version that was read", …);   // a stale version returns the refusal, not a crash
test("search finds pages and journal entries, and filters by area", …);
test("every write tool can be undone, leaving HQ exactly as it was", async () => {
  // for each write tool: dump every HISTORY_TABLES table, call the tool once, undoChange its batch, dump again: deepEqual.
  // Assert the list of tools exercised equals defs.filter((d) => d.write), so a new tool can't be missed.
});
test("changes from the connector are new until seen", …);     // via "chat"
```

- [ ] **Step 2:** Run. Expected: fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `pnpm test` and `pnpm run check` in `hq-mcp/`. Expected: `fail 0`, no type errors.
- [ ] **Step 5:** Commit: `HQ connector: an overview first, pages, areas and a journal`.

---

### Task 9: Home, Recent and the navigation

**Files:**
- Create: `hub/src/components/HqChanges.astro`, `hub/src/pages/admin/hq/recent.astro`, `hub/src/pages/admin/hq/career.astro` (the current `index.astro`, moved with `git mv`)
- Modify: `hub/src/pages/admin/hq/index.astro` (new content), `hub/src/components/HqNav.astro`, `hub/src/styles/hq.css`

**Interfaces:**
- Consumes: `areaCards`, `nextDates`, `buildDigest`, `needsYou`, `listChanges`, `markSeen`, `undoChange`, `addArea`, `setArea`
- Produces: `<HqNav current={HqView} filters bar types keep hint />`, where `HqView` gains `home`, `recent`, `me` and any area id; `dashboard` becomes `career`

Pages:
- **Nav, main row:** Home, each area from `listAreas`, Me, Recent. **Second row, on Career pages only:** Overview, Board, Checklist, Referees, Contacts, Firms, Calendar, Today, Items, Import. The tab "Documents" is renamed Checklist. Area chips appear in the filter bar on Items and Calendar.
- **Home,** in this order, as drawn in the spec: "Where I stand" with a card per area linking to it; the next 30 days; `2 things need you ›` linking to Today (left out at 0); "New since your last look" with "Mark all seen". A folded "Areas" section at the bottom adds, renames and archives areas.
- An old status is grey and reads `no recent status`. Moods are a word and a dot, never colour alone.
- **"Mark all seen"** posts the highest change id on the page, and passes it to `markSeen`.
- **`HqChanges`** shows summary, detail, when, and `from a chat`, `from the email sweep` or `by you`, with an Undo button when `undoable`. When undo is refused, the page shows the message and both versions of the record, field by field, with only the fields that differ.
- **Recent** is `listChanges` with no filter, 100 entries.

- [ ] **Step 1:** Build the pages and components. All of them post back to themselves and redirect with 303, like `today.astro`.
- [ ] **Step 2:** Run `pnpm build` and `pnpm test` in `hub/`. Expected: clean build, `fail 0`.
- [ ] **Step 3:** Check in the browser against a scratch database filled with example data (`wrangler dev --persist-to <scratch folder>`, the same local sign-in as phase 2):
  - Home on an empty HQ, then with statuses new and 31 days old;
  - Undo works, and a refused undo shows both versions;
  - "Mark all seen" empties the list;
  - at 375 px wide nothing scrolls sideways, in light and dark.
- [ ] **Step 4:** Commit: `HQ: a front page that says where I stand`.

---

### Task 10: Area pages, the Me page, Today's old items

**Files:**
- Create: `hub/src/components/HqAreaHead.astro`, `hub/src/pages/admin/hq/[area].astro`, `hub/src/pages/admin/hq/pages/[slug].astro`
- Modify: `hub/src/pages/admin/hq/career.astro`, `today.astro`, `items/[id].astro`, `items/index.astro`, `calendar.astro`

**Interfaces:**
- Consumes: `listAreas`, `setArea`, `addJournal`, `deleteJournal`, `listJournal`, `getPage`, `savePage`, `renderNotes`, `contactList`, `listItems`, `setStatus`

Pages:
- **`HqAreaHead`:** goal, status with its age, and a folded form to edit them. An old status is shown here in full, with its date.
- **`[area].astro`:** head, notes (`renderNotes`, with an Edit link), open items, the last 20 journal entries with an add form, and the people in that area. An unknown or archived id redirects to `/admin/hq`.
- **People** lists every contact in HQ, by last contact with the most recent first, showing `last spoke 4 Dec` or `no contact logged`. No follow-up dates.
- **Career** keeps the dashboard under the head.
- **`pages/[slug].astro`:** the page rendered, and a plain text box to edit it that carries the version. A stale save keeps the typed text on screen next to the refusal.
- **Today:** "Probably out of date" is a closed `<details>` with Done and Dropped buttons on each item.
- **Item form:** an Area menu. `?area=` presets it for a new item.

- [ ] **Step 1:** Build them.
- [ ] **Step 2:** Run `pnpm build` and `pnpm test` in `hub/`. Expected: clean build, `fail 0`.
- [ ] **Step 3:** Check in the browser on the scratch database: each area page; a page saved from two tabs (the second is refused and its text is kept); a journal entry with `<b>` in it shows the characters; an item moved between areas; Done on an out-of-date item; every old address still answers.
- [ ] **Step 4:** Commit: `HQ: a page for each area, and the Me page`.

---

### Task 11: Instructions, README and the whole check

**Files:**
- Modify: `hub/src/lib/hq-update.ts` (`claudeInstructions`), `hub/tests/hq-update.test.mjs`, `hq-mcp/README.md`

- [ ] **Step 1:** Update `claudeInstructions()`: HQ is "my private headquarters"; start with `hq_overview`; save settled facts without asking and say so in one line; never save guesses, passwords, or card, account or ID numbers; `area` is an optional field for a new item in a block, with the four ids. Extend its test to check for `hq_overview` and each area id.
- [ ] **Step 2:** Update the README:
  - the tool table (17 tools);
  - migration 0005 is needed;
  - only chats with the connector on can save, and claude.ai may ask for approval on each write until the tools are set to always allow;
  - this prompt for filling the Me page: `Interview me to fill in the Me page in HQ. Ask one question at a time, use my own words, skip anything I don't want to answer, and show me the text before you save it.`
- [ ] **Step 3:** Run everything: `pnpm test` in `hub/`, `hq-mcp/`, `bonds/` and `backtest/`; `pnpm build` and `pnpm check` in `hub/`; `pnpm run check` in `hq-mcp/`. Expected: `fail 0`, no errors.
- [ ] **Step 4:** Apply migration 0005 to a **copy** of the local database that holds the owner's items. Check that the item count is unchanged, that `project` and `skill` items are in `projects`, and that Home, Career, People and Today open.
- [ ] **Step 5:** Search the branch diff for every title, organization and `ext_id` in the local database, and for the owner's email address. Expected: no matches.
- [ ] **Step 6:** Commit: `HQ: instructions and setup notes for the whole-life HQ`.

## Release (each step needs the owner's OK)

1. Merge to `main` and push.
2. Note the D1 restore point (`wrangler d1 time-travel info blessedshoh-hub`), then apply migration 0005 to the live database. If the triggers fail to apply there, the migration doesn't go through; stop and report.
3. Deploy the hub, then the connector.
4. Check live: Home and Career open behind the sign-in, and signed-out visitors are still sent to it; `hq_overview` answers from a Claude chat; one change made there shows on Home and can be undone.
5. The owner refreshes the connector's tools in claude.ai, pastes the new instructions into their Projects, and runs the Me interview.
