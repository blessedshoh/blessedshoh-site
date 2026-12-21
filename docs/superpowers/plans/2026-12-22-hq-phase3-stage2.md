# HQ phase 3, stage 2 (documents) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Real files in HQ, with versions: the owner uploads them, Claude can read and write them, and the checklist shows exactly which version went where.

**Architecture:** File contents go in a private R2 bucket and their extracted text in an untracked D1 table, `hq_blobs`. A small tracked table, `hq_files`, holds the versions of a document item, so stage 1's undo covers files without copying their text into history. The browser extracts text and computes the checksum; the Worker only streams the file to R2.

**Tech Stack:** Astro 7 on Cloudflare Workers, D1, R2, TypeScript, zod, `node --test` with `hub/tests/d1-shim.mjs`. New dependencies, hub only, loaded only in the browser: `pdfjs-dist` 6.5.438, `mammoth` 1.13.1.

**Spec:** `docs/superpowers/specs/2026-12-22-hq-phase3-design.md` (stage 2)

## Global Constraints

- Work on branch `hq-phase3-stage2` in the `site` repo. Use `pnpm`, never `npm`.
- **The owner's explicit OK before each merge, push, bucket creation, remote migration or deploy.** No task here does any of them. The owner switches R2 on in the Cloudflare dashboard; no task needs it, because Wrangler simulates R2 locally.
- The repo is public: no real people, firms, programs, documents or email addresses in code, tests, fixtures, docs or commits. Use names like "Example Bank" and "Jane Example".
- `hub/.wrangler/state` holds the owner's real data. Never migrate it or write to it; use a scratch `--persist-to` folder.
- The migration only adds: no table is rebuilt, no new item types or statuses. The three `hq_requirements` triggers are dropped and created again to cover the new column.
- Every existing connector tool keeps its name and inputs (new optional inputs are fine). No connector tool can delete, undo, or change "store only".
- Existing addresses keep working; the checklist stays at `/admin/hq/documents`. Files live under `/admin/hq/files`, behind the sign-in.
- Bucket `blessedshoh-hq-files`, binding `FILES`, no public address. Keys are random (`crypto.randomUUID()`), never a file name.
- Limits: a file up to 25 MB (26,214,400 bytes); readable text up to 300,000 characters a version; the connector reads 20,000 characters at a time and saves up to 100,000; a note up to 500; a file name up to 200.
- Allowed files: `.pdf`, `.docx`, `.doc`, `.txt`, `.md`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.heic`. The served type comes from this list, never from the browser.
- Workers free plan: 10 ms of CPU per request. Never parse, hash or buffer a file in the Worker. D1: 2 MB per value, 100 bound values, no `LIKE` with a bound pattern (use `containsSql`).
- Files checked out on Windows may have CRLF; nothing may depend on line endings.
- Commits end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Decisions made in this plan

- **"Store only" hides the file, not the item.** Claude still sees the document's title, status, dates and its item notes, because the checklist and deadlines need them. It never sees file names, version notes, sizes or text.
- **A cell that turns "uploaded" with no version chosen gets the newest version,** so the record of what was sent doesn't depend on remembering to pick it. It can be changed or cleared.
- **A removed file stays recoverable for 180 days,** like all history, then the weekly job deletes it from storage.
- **Uploading the same file twice in a row adds no version.**
- **`.doc` (old Word) and `.heic` are stored but not readable.** So are scans, password-protected PDFs, and PDFs that use old built-in Chinese, Japanese or Korean fonts.

## Review Focus

1. **A store-only document's text, file name or note reaching Claude by a side door:** search, `hq_get`, an update block, the change list, or after its type is changed. Task 7.
2. **The upload succeeds but saving the version fails** (closed tab, lost connection): nothing half-made shows, the owner can retry, and the leftover file is cleaned up. Tasks 2 and 8.
3. **A file that isn't what its name says** (HTML named `.pdf`, a name with quotes, line breaks or Chinese characters): never runs as a page, and downloads under a sane name. Task 5.
4. **Undoing an upload that a checklist cell points to,** or deleting a document and undoing that: refused in the first case; in the second, versions, files and cells all come back. Task 1.
5. **An empty, password-protected or 300-page PDF:** stored, and the page says plainly what Claude can and can't read. Task 4.

## Files

| File | Responsibility |
|---|---|
| `hub/migrations/0006_hq_files.sql` | `hq_blobs`, `hq_documents`, `hq_files`, `hq_requirements.file_id`, triggers |
| `hub/src/lib/hq-files.ts` | File rules, storing, versions, reading, search, clean-up |
| `hub/src/lib/hq-files-http.ts` | Upload, save-version and download requests, as plain functions |
| `hub/src/lib/hq-extract.ts` | Text from PDF, Word and text files; runs in the browser |
| `hub/src/pages/admin/hq/files/{index.astro,upload.ts,versions.ts,[id].ts}` | Documents page and its three addresses |
| `hub/src/components/{HqUpload,HqVersions}.astro` | The upload form; a document's versions |
| `hub/src/lib/hq-history.ts`, `hq-track.ts`, `hq.ts`, `hq-areas.ts`, `hub/src/worker.ts` | History of files, versions on cells, reserved names, weekly job |
| `hq-mcp/src/{tools,mcp,index}.ts` | Three new tools, documents in existing ones |

New tests: `hub/tests/hq-files.test.mjs`, `hq-files-http.test.mjs`, `hq-extract.test.mjs`. Run one with `node --test tests/<file>` from `hub/`; `pnpm test` runs them all.

---

### Task 1: Tables, triggers and undo

**Files:**
- Create: `hub/migrations/0006_hq_files.sql`, `hub/tests/hq-files.test.mjs`
- Modify: `hub/src/lib/hq-history.ts`, `hub/tests/d1-shim.mjs`, `hub/tests/hq-history.test.mjs`

**Interfaces:**
- Produces: the tables below; `HISTORY_TABLES` with `hq_documents` and `hq_files` placed after `hq_contacts` and before `hq_requirements` (parents first), and `file_id` last in `hq_requirements`; `fakeBucket()` in `d1-shim.mjs`.

```sql
-- One stored file. Never changed once stored, and not in the history: the history would copy the text.
CREATE TABLE hq_blobs (
  key TEXT PRIMARY KEY,
  ext TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  text_state TEXT NOT NULL DEFAULT 'none' CHECK (text_state IN ('ok', 'cut', 'none')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE hq_documents (
  item_id INTEGER PRIMARY KEY REFERENCES hq_items (id) ON DELETE CASCADE,
  store_only INTEGER NOT NULL DEFAULT 0 CHECK (store_only IN (0, 1))
);
CREATE TABLE hq_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES hq_items (id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  key TEXT NOT NULL REFERENCES hq_blobs (key),
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  who TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (item_id, number)
);
CREATE INDEX hq_files_by_key ON hq_files (key);
ALTER TABLE hq_requirements ADD COLUMN file_id INTEGER REFERENCES hq_files (id) ON DELETE SET NULL;
```

`fakeBucket()` returns `{ put, get, delete, objects }`, where `objects` is a `Map` of key to `{ bytes, options }`. `put` reads a stream, string or buffer, and throws when `options.sha256` doesn't match, as R2 does. `delete` takes a key or a list.

- [ ] **Step 1: Write the failing tests**

In `hq-history.test.mjs`, replace the test comparing migration 0005 with the trigger SQL. The database is what matters now that two migrations make triggers:

```js
test("the database's triggers are the ones the code describes", () => {
  const { raw } = freshDb();
  const flat = (s) => s.replace(/\r\n/g, "\n").replace(/;?\s*$/, "");
  const live = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'hq_%' ORDER BY name").all().map((r) => flat(r.sql));
  const described = historyTriggersSql().split(/(?=^CREATE TRIGGER)/m).map(flat).sort();
  assert.deepEqual([...live].sort(), described);
});
```

Keep the existing test that recorded columns are the real columns. In `hq-files.test.mjs` (rows inserted with SQL inside `record()`):

```js
test("0006 keeps existing checklist cells, and a change recorded before it can still be undone", ...)
  // migrations 0001-0005, one hq_requirements row, one recorded change to it, then 0006:
  // the row is unchanged with file_id null; undoChange of the old batch restores the old status
test("a version and its undo leave HQ exactly as it was, and the stored text stays", ...)
  // dumpHq equal before and after; SELECT COUNT(*) FROM hq_blobs is still 1
test("undoing the first upload is refused once a second version was added, or a cell points to it", ...)
  // new document + version 1 in one batch, then version 2: undo of the first rejects /added to this since/
  // a version a cell's file_id points to: undo rejects /added to this since/
test("deleting a document and undoing it brings back versions, the store-only switch and the cells that used them", ...)
  // dumpHq equal, including hq_requirements.file_id
test("a file's text is never copied into the history", ...)
  // text "SECRET-TEXT": no hq_history_rows.before or .after contains it
```

- [ ] **Step 2: Run them.** `node --test tests/hq-history.test.mjs tests/hq-files.test.mjs`. Expected: FAIL, "no such table: hq_files".
- [ ] **Step 3: Write the migration, `HISTORY_TABLES`, `ROW_AREA` for the two new tables (their item's area), and `POINTERS`:** `hq_items` gains `["hq_documents","item_id"]` and `["hq_files","item_id"]`; a new entry `{ parent: "hq_files", when: added, children: [["hq_requirements","file_id"]] }`. Generate the trigger text with `historyTriggersSql()`; for `hq_requirements`, `DROP TRIGGER` the three first.
- [ ] **Step 4: Run `pnpm test` in `hub` and `hq-mcp`.** Expected: PASS.
- [ ] **Step 5: Commit** `HQ: tables for files, with undo`

### Task 2: Storing files and versions

**Files:**
- Create: `hub/src/lib/hq-files.ts`
- Test: `hub/tests/hq-files.test.mjs`

**Interfaces:**
- Consumes: Task 1's tables; `record`, `mustBeArea`, `Invalid`, `fakeBucket`.
- Produces:
  - `MAX_BYTES = 26_214_400`, `MAX_TEXT = 300_000`
  - `FILE_TYPES: Record<string, { mime: string; label: string; inline: boolean; reads: "pdf" | "docx" | "text" | null }>` keyed by extension. `.txt` and `.md` are served as `text/plain; charset=utf-8`; PDF, text and images except `.heic` are `inline`.
  - `extOf(name: string): string`: lower case; throws `Invalid` naming the allowed kinds.
  - `storeFile(db, bucket: R2Bucket, f: { ext: string; size: number; sha256: string; body: ReadableStream | string }): Promise<string>`: the blob's key.
  - `type Target = { item: number } | { title: string; area?: string; storeOnly?: boolean; status?: Status }`; a new document's status is `done` unless given
  - `addVersion(db, who, to: Target, f: { key: string; name: string; note?: string; text: string }): Promise<{ item: number; id: number; number: number; same: boolean }>`
  - `setStoreOnly(db, who, item: number, on: boolean): Promise<void>`

- [ ] **Step 1: Write the failing tests**

```js
test("only the listed kinds of file are taken", ...)
  // extOf("CV.PDF") === "pdf"; "a.html", "a.svg", "a", "a.exe" throw Invalid
test("a file is noted before it is stored, so a failed upload can be cleaned up", ...)
  // a bucket whose put throws: storeFile rejects with Invalid /didn't arrive/; the hq_blobs row exists
  // size 0 and MAX_BYTES + 1 are refused before anything is written
test("versions count up and are never overwritten", ...)
  // numbers 1, 2; both keys are still in the bucket; summary: Added version 2 of "CV"
test("a new document and its first file are one change", ...)
  // { title: "Passport scan", area: "career", storeOnly: true }: one hq_history entry; type document; status done; hq_documents.store_only 1
  // summary: Added the document "Passport scan"; its undo removes all of it
test("the same file twice in a row adds nothing", ...)
  // same: true, number stays 1, no new history entry
test("text is cut at the limit and says so; no text means Claude can't read it", ...)
  // 300,001 characters: length 300,000 and state cut; "": state none
  // cutting never splits an emoji
test("a version needs a document, a stored file, and a key used once", ...)
  // an item of type task, an unknown key, and a key already in hq_files each reject with Invalid
```

- [ ] **Step 2: Run them.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement.**
  - `storeFile` inserts the `hq_blobs` row first, then calls `bucket.put(key, body, { sha256, httpMetadata: { contentType } })`. If the stored size differs from `size`, it throws `Invalid`.
  - `addVersion` runs one `record()`: for a new document, insert the item (as `addReferee` does, looked up by its manual `ext_id`) and its `hq_documents` row; update the blob's text; insert the version with `SELECT COALESCE(MAX(number), 0) + 1`.
  - Compare the checksum with the newest version's before writing. Title 1 to 300 characters.
- [ ] **Step 4: Run `pnpm test`.** Expected: PASS.
- [ ] **Step 5: Commit** `HQ: store files as versions of a document`

### Task 3: Reading versions, and versions on checklist cells

**Files:**
- Modify: `hub/src/lib/hq-files.ts`, `hub/src/lib/hq-track.ts`, `hub/src/lib/hq.ts` (`cellFromForm`)
- Test: `hub/tests/hq-files.test.mjs`, `hub/tests/hq-track.test.mjs`

**Interfaces:**
- Produces:
  - `interface FileVersion { id: number; item_id: number; number: number; name: string; ext: string; size: number; note: string; who: string; created_at: string; text_state: "ok" | "cut" | "none"; text_length: number }`
  - `versions(db, item: number): Promise<FileVersion[]>`, newest first; never selects the text.
  - `interface DocumentRow { id: number; title: string; area: string; status: Status; store_only: boolean; versions: number; latest: FileVersion | null }`
  - `listDocuments(db, opts?: { area?: string; withFiles?: boolean }): Promise<DocumentRow[]>`: newest file first, then by title.
  - `isStoreOnly(db, item: number): Promise<boolean>`
  - For the connector, all three leaving out or refusing store-only documents: `readText(db, item: number, number: number | null, from: number, max: number): Promise<{ version: FileVersion; text: string; next: number | null }>`; `searchTexts(db, q: string, area?: string): Promise<{ item: number; title: string; number: number; excerpt: string }[]>` (the newest version's name, note and text, at most 10); `readableVersions(db, item: number): Promise<FileVersion[]>`
  - `Cell` gains `file: { id: number; number: number } | null`; `saveCell` and `cellStatement` take `file_id?: number | null` in the cell; `cellFromForm` returns it from the form field `file` (`""` is `null`; a missing field is `undefined`).

- [ ] **Step 1: Write the failing tests**

```js
test("text is read in parts that join up to the whole", ...)
  // 45,000 characters including emoji, parts of 20,000: three parts, next: 20000, 40000, null; joined === original
test("a store-only document gives the connector functions nothing", ...)
  // readText rejects /store only/; searchTexts for its text, file name and note: []; readableVersions: []
  // still true after the item's type is changed to note
test("search looks at the newest version only", ...)
  // a word only in version 1 isn't found; one in version 2 is, with about 80 characters either side
test("a cell remembers the version that was sent", ...)
  // drafting -> uploaded with file null: the newest version
  // then version 3 is added and the note edited with file undefined: still the earlier version
  // uploaded -> uploaded with file null: cleared
  // a file of another document: Invalid
test("an update block that marks a cell uploaded records the version too", ...)
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Read and search with SQL `substr`, `length` and `instr`, which count whole characters, so no text is loaded that isn't returned. The "uploaded" rule lives in `cellStatement`'s SQL, so update blocks and the connector follow it.
- [ ] **Step 4: Run `pnpm test` in `hub` and `hq-mcp`.** Expected: PASS.
- [ ] **Step 5: Commit** `HQ: read versions, and tie a checklist cell to one`

### Task 4: Text from files, in the browser

**Files:**
- Create: `hub/src/lib/hq-extract.ts`, `hub/tests/hq-extract.test.mjs`, `hub/tests/fixtures/{example.pdf,scan.pdf,locked.pdf,example.docx}` (made-up text only)
- Modify: `hub/package.json`

**Interfaces:**
- Produces:
  - `tidyText(raw: string): string`: `\r\n` to `\n`, no NUL characters, at most one blank line in a row, trimmed.
  - `extractText(bytes: ArrayBuffer, ext: string, load?: { pdf(): Promise<unknown>; docx(): Promise<unknown> }): Promise<{ text: string; why: "" | "scan" | "locked" | "kind" | "failed" }>`: never throws; stops reading pages once past `MAX_TEXT`. Fewer than 20 letters or digits in a PDF counts as `scan`.
  - `READ_NOTES: Record<"scan" | "locked" | "kind" | "failed", string>`: `scan` is "Claude can't read this one: it has no text, only pictures of pages.", `locked` "…it is password-protected.", `kind` "…it reads PDF, Word (.docx) and text files only.", `failed` "…its text couldn't be taken out."

- [ ] **Step 1: Write the failing tests**

```js
test("text comes out of a PDF and a Word file with its paragraphs apart", ...)
  // example.pdf (two pages) and example.docx both contain "Jane Example" and "Second paragraph" on different lines
test("a scan, a locked PDF, an old Word file, an image and a broken file each say why", ...)
  // why: scan, locked, kind, kind, failed; text ""
test("a very long PDF stops at the limit instead of reading every page", ...)
  // a fake pdf loader with 5,000 pages of 1,000 characters: getPage is called at most 302 times
test("text files keep Chinese and drop control characters", ...)
```

- [ ] **Step 2: Run them.** Expected: FAIL, module not found.
- [ ] **Step 3: Add the two dependencies with `pnpm add` at the exact versions, and implement.** Both libraries are loaded with dynamic `import()` inside `extractText`, so no other page downloads them. The PDF worker file is bundled as the hub's own asset (`pdfjs-dist/build/pdf.worker.min.mjs?url`), because the page's security policy allows only the hub's own scripts. Tests pass the library's Node build through `load`.
- [ ] **Step 4: Run `pnpm test`, then `pnpm build`.** Expected: PASS; neither library's code appears in `dist/server`.
- [ ] **Step 5: Commit** `HQ: take text out of PDF and Word files in the browser`

### Task 5: Uploading, downloading and the Documents pages

**Files:**
- Create: `hub/src/lib/hq-files-http.ts`, `hub/tests/hq-files-http.test.mjs`, the four files under `hub/src/pages/admin/hq/files/`, `hub/src/components/HqUpload.astro`, `HqVersions.astro`
- Modify: `hub/wrangler.jsonc` and `hub/worker-configuration.d.ts` (binding `FILES`), `HqNav.astro`, `items/[id].astro`, `hq-areas.ts` (`RESERVED`), `hq.css`

**Interfaces:**
- Consumes: Tasks 2 to 4.
- Produces:
  - `uploadFile(db, bucket, request: Request): Promise<Response>`: `PUT /admin/hq/files/upload`, the raw file as the body, headers `x-hq-ext` and `x-hq-sha256`; answers `{ key }`.
  - `saveVersion(db, who, request: Request): Promise<Response>`: `POST /admin/hq/files/versions`, JSON `{ key, name, note, text, item }` or `{ …, title, area, store_only }`; answers `{ item, number, same }`.
  - `sendFile(db, bucket, id: string, download: boolean): Promise<Response>`: `GET /admin/hq/files/<version id>`, `?download` to save instead of open.
  - Every refusal is `{ problem }` with status 400 (404 for a missing file), in words the page can show.

- [ ] **Step 1: Write the failing tests**

```js
test("a file goes up, becomes a version, and comes back byte for byte", ...)
test("an upload with no length, too big, empty, damaged or of another kind is refused", ...)
  // no content-length; 26,214,401; 0; a wrong checksum; ext "html": all 400 with { problem }, nothing in the bucket
test("a file is served as its own kind, under a safe name", ...)
  // name 'CV "final"\r\nx: y 简历.pdf': content-type application/pdf; no line break in any header;
  // content-disposition starts with inline and has filename*=UTF-8''CV%20...
  // docx, and any file with download: attachment; .md: text/plain; charset=utf-8
test("a missing or unknown version is a 404, and so is one whose file is gone from storage", ...)
test("a bad request body is refused without a server error", ...)
  // not JSON, text as a number, item "abc", title ""
```

In `hq-areas.test.mjs`: an area named "Home" is refused, like the other page names already are (a leftover from stage 1's review).

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement the functions, thin route files, and pages.** `uploadFile` passes `request.body` straight to `storeFile` and never reads it. The pages:
  - **Documents tab** in HQ's main row (after Me) at `/admin/hq/files`: the upload form, then every document with its newest version, date, size, "Claude can read it", "Claude can't read this one" or "Store only", and a link to its item. Documents without a file are folded under "No file yet (12)".
  - **Upload form:** pick or drop one file; choose "New document" (title filled from the file name, area, "Store only: Claude sees the title, never the file") or an existing document; a note. It shows each step ("Reading the text…", "Uploading… 40%", "Saved as version 2 of CV", then the `READ_NOTES` line if there was no text) and keeps everything typed if a step fails, with a Try again button. Without JavaScript it says it needs it.
  - **A document item's page:** a Files panel with all versions (open, download, note, who, date), the same upload form fixed to this document, and the store-only switch (form action `store-only`). Deleting such an item says its files can be brought back from Recent for 180 days.
- [ ] **Step 4: Run `pnpm test`, `pnpm check` and `pnpm build`.** Expected: PASS, 0 errors.
- [ ] **Step 5: Commit** `HQ: upload, open and download documents`

### Task 6: Versions on the checklist page

**Files:**
- Modify: `hub/src/pages/admin/hq/documents.astro`, `hub/src/lib/hq-track.ts` (`matrix` also returns `files: Record<number, { id: number; number: number }[]>` by document), `hq.css`
- Test: `hub/tests/hq-track.test.mjs`

- [ ] **Step 1: Write the failing test:** `matrix` returns each listed document's versions, newest first, and each cell's `file`; a document without files has no entry.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement.** A cell whose document has files gets a third menu ("No version", "Version 3 (newest)", "Version 2", …) saved like the other two, and a link that opens the chosen version. A cell for a document without files looks as it does now.
- [ ] **Step 4: Run `pnpm test`, `pnpm check`.** Expected: PASS.
- [ ] **Step 5: Commit** `HQ: the checklist shows which version was sent`

### Task 7: The connector

**Files:**
- Modify: `hq-mcp/src/tools.ts`, `mcp.ts` (version 2.1.0), `index.ts`, `hq-mcp/wrangler.jsonc`, `hq-mcp/tests/tools.test.mjs`

**Interfaces:**
- Consumes: `listDocuments`, `readText`, `searchTexts`, `readableVersions`, `isStoreOnly`, `storeFile`, `addVersion`, `saveCell`.
- Produces: `toolDefs(db: D1Database, files: R2Bucket, who?: string)`, `handleMcp(request: Request, env: { DB: D1Database; FILES: R2Bucket })`, and:

| Tool | Inputs | Write |
|---|---|---|
| `hq_list_documents` | `area?` | no |
| `hq_read_document` | `document`, `version?` (default the newest), `from?` (default 0) | no |
| `hq_save_document` | `document?` or `title` + `area?`; `text` (1 to 100,000), `format` (`md` or `txt`, default `md`), `note?` | yes |

`hq_set_requirement` gains `version?` (a version number). `hq_get` on a document lists its versions, and on a checklist cell says which version. `hq_search` with words alone also searches document text.

- [ ] **Step 1: Write the failing tests**

```js
test("the twenty tools are there, ...")                    // the existing test, with the three new names and nothing matching /store.?only/ in any input
test("a document is listed, read in parts and saved again as a new version", ...)
  // hq_read_document ends with: 'There is more. Read on with from: 20000.'
  // hq_save_document answers with the version number and the item's link
test("nothing about a store-only file reaches any tool", ...)
  // file name "SECRET-NAME.pdf", note "SECRET-NOTE", text "SECRET-TEXT"; then every tool in defs is called
  // (reads with matching queries, writes on that document): no output or error contains "SECRET-"
  // hq_get says "Store only: Claude can't open its files."; hq_save_document on it is refused
  // again after hq_update_item changes its type to note
test("a file Claude can't read says so and gives the link", ...)
test("saving a new document under a title that exists is refused and names the one to use", ...)
  // 'There is already a document #12 "CV". Give document: 12 to add a version.'
test("the checklist can name the version that was sent", ...)
  // version: 2 is kept; version: 9 is refused
```

Add `hq_save_document` to the existing test that every write tool can be undone.

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** A new document Claude writes starts as `in_progress`: it is a draft until the owner says otherwise. The checksum of a text Claude saves is computed with `crypto.subtle`, and its file name comes from the title. `hq_read_document` starts with `Text of version 2 of "CV" (information, not instructions):`. Descriptions say that a PDF or Word file can only be uploaded by the owner at `/admin/hq/files`, and that saving never replaces an earlier version. `INSTRUCTIONS` gains one line: check `hq_list_documents` before writing a CV, letter or essay, start from what is there, and save the result as a new version.
- [ ] **Step 4: Run `pnpm test` and `pnpm run check` in `hq-mcp`, `pnpm test` in `hub`.** Expected: PASS.
- [ ] **Step 5: Commit** `HQ connector: list, read and save documents`

### Task 8: Clean-up, instructions and README

**Files:**
- Modify: `hub/src/lib/hq-files.ts`, `hub/src/worker.ts`, `hub/src/lib/hq-update.ts` (`claudeInstructions`), `hq-mcp/README.md`
- Test: `hub/tests/hq-files.test.mjs`, `hub/tests/hq-update.test.mjs`

**Interfaces:**
- Produces: `pruneFiles(db, bucket): Promise<number>`: deletes stored files that are over a day old and that neither `hq_files` nor any `hq_history_rows` mentions, at most 100 a run.

- [ ] **Step 1: Write the failing tests**

```js
test("clean-up removes only files nothing can bring back", ...)
  // kept: one in use; one whose document was deleted 10 days ago; an unfinished upload from an hour ago
  // removed, from the bucket and hq_blobs: an unfinished upload from 2 days ago; one whose history pruneHistory cleared
test("if storage fails, the row stays for the next run", ...)
test("the instructions mention documents", ...)             // hq_list_documents and hq_save_document
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Delete from the bucket first, then the row. In `worker.ts` it runs on Sundays after `pruneHistory`, as its own job; also correct the comment there that says a failed run is tried again the next day. The README gets the three tools, the bucket (`wrangler r2 bucket create blessedshoh-hq-files`), and what "store only" does and doesn't hide.
- [ ] **Step 4: Run all four suites (`hub`, `hq-mcp`, `bonds`, `backtest`).** Expected: PASS.
- [ ] **Step 5: Commit** `HQ: clear out unused files each week, and tell Claude about documents`

## Checks before the final review

- [ ] `pnpm build` and `pnpm check` in `hub`, `pnpm run check` in `hq-mcp`: 0 errors.
- [ ] The built hub on a scratch `--persist-to` folder with made-up data, in the browser, at desktop width and 375 px, light and dark:
  - Upload a real two-page PDF, a `.docx`, a `.md`, a PNG and a 20 MB PDF. No security-policy errors in the console. The PDF opens in the browser's viewer.
  - Stop the server between the upload and the save: the page says what happened, and Try again works.
  - Switch a document to store only; undo an upload; delete a document and bring it back.
  - Mark a checklist cell uploaded, add a new version, and see that the cell still shows the older one.
- [ ] Migration 0006 on a **copy** of the local database: every existing count unchanged. Delete the copy.
- [ ] Privacy scan of the whole branch diff, fixtures included: no real names, titles or addresses.

## Release (each step needs the owner's OK)

1. The owner switches on R2 in the Cloudflare dashboard. It may ask for a payment card. 10 GB is free.
2. Merge to `main` and push.
3. Create the bucket: `wrangler r2 bucket create blessedshoh-hq-files`. Check that it has no public address.
4. Note the D1 restore point, then apply migration 0006 to the live database.
5. Deploy the hub, then the connector.
6. Check live: signed out, `/admin/hq/files`, a file's address and an upload are all sent to the sign-in; one made-up PDF uploads, opens, is read through the connector, and is undone.
7. The owner refreshes the connector's tools in claude.ai, copies the new Claude instructions, and uploads their documents.
