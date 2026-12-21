// HQ's history: what a write changed, so it can be reviewed and undone.
import assert from "node:assert/strict";
import { test } from "node:test";

import { HISTORY_TABLES, changeConflicts, historyTriggersSql, listChanges, markSeen, pruneHistory, record, undoChange } from "../src/lib/hq-history.ts";
import { deleteItem, saveItem, setStatus } from "../src/lib/hq-db.ts";
import { addReferee, deleteFirm, deleteLetter, logTouch, markReferee, saveCell, saveContactInfo, saveFirm, saveLetter, setStage } from "../src/lib/hq-track.ts";
import { applyImport, applyUpdate, parseUpdate } from "../src/lib/hq-update.ts";
import { importSql, parseExport } from "../src/lib/hq.ts";
import { Invalid } from "../src/lib/validate.ts";
import { dumpHq, freshDb, migration } from "./d1-shim.mjs";

const item = (id, over = {}) => ({ id, type: "application", title: `Title ${id}`, status: "in_progress", ...over });

function setup() {
  const { raw, db } = freshDb();
  raw.exec(
    importSql(
      parseExport(
        JSON.stringify({
          source: "career",
          items: [
            item("app", { title: "Analyst", organization: "Example Bank" }),
            item("program", { type: "program", title: "Example MSc" }),
            item("cv", { type: "document", title: "CV", related_ids: ["program"] }),
            item("jane", { type: "contact", title: "Jane Example", status: "idea", related_ids: ["app"] }),
          ],
        }),
      ),
      { overwrite: false, now: "2026-12-01 01:00:00" },
    ),
  );
  const id = (ext) => raw.prepare("SELECT id FROM hq_items WHERE ext_id = ?").get(ext).id;
  const all = (sql, ...args) => raw.prepare(sql).all(...args).map((r) => ({ ...r }));
  return { raw, db, id, all };
}
const recording = (raw) => raw.prepare("SELECT value FROM hq_state WHERE key = 'recording'").get()?.value ?? "";
const col = (table, name) => HISTORY_TABLES[table].columns.indexOf(name);

test("the database's triggers are the ones the code describes", () => {
  const { raw } = freshDb();
  const flat = (sql) => sql.replace(/\r\n/g, "\n").replace(/;?\s*$/, "");
  const live = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'hq_%'").all().map((r) => flat(r.sql));
  assert.deepEqual(live.sort(), historyTriggersSql().split(/(?=^CREATE TRIGGER)/m).map(flat).sort());
});

test("every table's recorded columns are its real columns, within D1's 32 arguments", () => {
  const { raw } = freshDb();
  for (const [table, t] of Object.entries(HISTORY_TABLES)) {
    assert.deepEqual(t.columns, raw.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name), table);
    assert.ok(t.columns.length <= 32, table);
  }
});

test("record stores before and after, who and how, and logs the change", async () => {
  const { raw, db, id, all } = setup();
  const out = await record(db, "claude-connector", "Edited", [db.prepare("UPDATE hq_items SET title = 'New' WHERE id = ? RETURNING id").bind(id("app"))]);
  assert.deepEqual(out.map((r) => r.results.map((x) => x.id)), [[id("app")]]);

  const entries = all("SELECT batch, who, via, area, summary, undone_at FROM hq_history");
  assert.equal(entries.length, 1);
  const { batch, ...entry } = entries[0];
  assert.deepEqual(entry, { who: "claude-connector", via: "chat", area: "career", summary: "Edited", undone_at: null });
  const rows = all("SELECT * FROM hq_history_rows");
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].batch, rows[0].tbl, rows[0].key], [batch, "hq_items", JSON.stringify([id("app")])]);
  assert.equal(JSON.parse(rows[0].before)[col("hq_items", "title")], "Analyst");
  assert.equal(JSON.parse(rows[0].after)[col("hq_items", "title")], "New");
  assert.deepEqual(all("SELECT who, area, summary FROM changes"), [{ who: "claude-connector", area: "hq", summary: "Edited" }]);
  assert.equal(recording(raw), "");
});

test("a sweep and the site are told apart from a chat", async () => {
  const { db, id, all } = setup();
  for (const who of ["claude-sweep", "owner@example.com"]) {
    await record(db, who, who, [db.prepare("UPDATE hq_items SET title = title || '!' WHERE id = ?").bind(id("app"))]);
  }
  assert.deepEqual(all("SELECT via FROM hq_history ORDER BY id").map((r) => r.via), ["sweep", "site"]);
});

test("an insert has no before, a delete has no after, and a cascade is recorded too", async () => {
  const { db, id, all } = setup();
  await record(db, "claude-connector", "Logged", [db.prepare("INSERT INTO hq_touches (item_id, day, channel, direction) VALUES (?, '2026-12-01', 'email', 'out')").bind(id("jane"))]);
  const [added] = all("SELECT tbl, before, after FROM hq_history_rows");
  assert.equal(added.tbl, "hq_touches");
  assert.equal(added.before, null);
  assert.ok(added.after);
  assert.equal(all("SELECT area FROM hq_history")[0].area, "career"); // through the contact it belongs to

  await record(db, "owner@example.com", "Deleted", [db.prepare("DELETE FROM hq_items WHERE id = ?").bind(id("jane"))]);
  const gone = all("SELECT tbl, before, after FROM hq_history_rows WHERE batch = (SELECT batch FROM hq_history WHERE summary = 'Deleted') ORDER BY tbl");
  assert.deepEqual(gone.map((r) => r.tbl), ["hq_contacts", "hq_items", "hq_links", "hq_touches"]);
  assert.ok(gone.every((r) => r.before && r.after === null));
  assert.equal(all("SELECT area FROM hq_history WHERE summary = 'Deleted'")[0].area, "career");
});

test("writes outside record leave no history", () => {
  const { raw, all } = setup();
  raw.exec("UPDATE hq_items SET title = 'x'");
  assert.deepEqual(all("SELECT * FROM hq_history_rows"), []);
});

test("a failed batch leaves nothing behind and recording off", async () => {
  const { raw, db, id, all } = setup();
  await assert.rejects(
    record(db, "claude-connector", "Broken", [
      db.prepare("UPDATE hq_items SET title = 'x' WHERE id = ?").bind(id("app")),
      db.prepare("UPDATE hq_items SET status = 'nonsense' WHERE id = ?").bind(id("app")),
    ]),
  );
  assert.deepEqual([all("SELECT * FROM hq_history"), all("SELECT * FROM hq_history_rows"), all("SELECT * FROM changes")], [[], [], []]);
  assert.equal(recording(raw), "");
  assert.equal(raw.prepare("SELECT title FROM hq_items WHERE id = ?").get(id("app")).title, "Analyst");
});

test("a write that changes no row leaves no history entry", async () => {
  const { db, id, all } = setup();
  await record(db, "claude-connector", "Nothing", [db.prepare("UPDATE hq_items SET title = 'x' WHERE id = -1")]);
  await record(db, "claude-connector", "Same again", [db.prepare("UPDATE hq_items SET title = title WHERE id = ?").bind(id("app"))]);
  assert.deepEqual([all("SELECT * FROM hq_history"), all("SELECT * FROM hq_history_rows")], [[], []]);
});

test("the Me page starts the same whether Git checked the migration out with LF or CRLF", () => {
  for (const eol of ["\n", "\r\n"]) {
    const { raw } = freshDb(["0001_initial.sql", "0002_treasury.sql", "0003_hq.sql", "0004_hq_phase2.sql"]);
    raw.exec(migration("0005_hq_areas.sql").replace(/\r?\n/g, eol));
    const { body } = raw.prepare("SELECT body FROM hq_pages WHERE slug = 'me'").get();
    assert.ok(body.startsWith("## Who I am\n\n## What I've done\n"), JSON.stringify(eol));
    assert.ok(!body.includes("\r"), JSON.stringify(eol));
  }
});

test("the seeds: four areas, the Me page, and projects and skills moved", () => {
  const { raw } = freshDb(["0001_initial.sql", "0002_treasury.sql", "0003_hq.sql", "0004_hq_phase2.sql"]);
  raw.exec("INSERT INTO hq_items (source, ext_id, type, title, status) VALUES ('career', 's', 'skill', 'Example skill', 'idea'), ('career', 'g', 'goal', 'Example goal', 'idea')");
  raw.exec(migration("0005_hq_areas.sql"));
  const rows = (sql) => raw.prepare(sql).all().map((r) => Object.values(r));
  assert.deepEqual(rows("SELECT ext_id, area FROM hq_items ORDER BY ext_id"), [["g", "career"], ["s", "projects"]]);
  assert.deepEqual(rows("SELECT id, name, mood FROM hq_areas ORDER BY position"), [
    ["career", "Career", "unset"], ["projects", "Projects", "unset"], ["people", "People", "unset"], ["health", "Health", "unset"],
  ]);
  assert.deepEqual(rows("SELECT slug, area, title, version FROM hq_pages ORDER BY slug"), [
    ["career", "career", "Career notes", 1], ["health", "health", "Health notes", 1], ["me", null, "Me", 1],
    ["people", "people", "People notes", 1], ["projects", "projects", "Projects notes", 1],
  ]);
  assert.match(raw.prepare("SELECT body FROM hq_pages WHERE slug = 'me'").get().body, /^## Who I am\n\n## What I've done\n\n[\s\S]*## How I like to work with Claude\n$/);
  assert.deepEqual(rows("SELECT * FROM hq_history_rows"), []);
});

// --- every write path -------------------------------------------------------------------------

const OWNER = "owner@example.com";
const fields = (over = {}) => ({
  type: "task", title: "Example task", organization: "", status: "idea", priority: "medium", deadline: null, submitted: null, decision: null,
  event: null, details: "", next_action: "", links: [], source_chat: "", unconfirmed: 0, ...over,
});
const firm = { name: "Example Bank", app_limit: 2, used_outside: 0, sponsorship: "unknown", notes: "" };
const touch = { day: "2026-12-01", channel: "email", direction: "out", summary: "Asked about the role" };

test("every HQ write leaves one history entry", async () => {
  const writes = {
    "saveItem (new)": (s) => saveItem(s.db, OWNER, null, fields()),
    "saveItem (edit)": (s) => saveItem(s.db, OWNER, s.id("app"), fields({ type: "application" })),
    setStatus: (s) => setStatus(s.db, OWNER, s.id("app"), "submitted"),
    deleteItem: (s) => deleteItem(s.db, OWNER, s.id("app")),
    saveCell: (s) => saveCell(s.db, OWNER, s.id("cv"), s.id("program"), { requirement: "required", status: "ready", note: "" }),
    saveLetter: (s) => saveLetter(s.db, OWNER, s.id("jane"), s.id("program"), { status: "agreed" }),
    markReferee: (s) => markReferee(s.db, OWNER, s.id("jane"), true),
    addReferee: (s) => addReferee(s.db, OWNER, { title: "Prof Example", organization: "", email: "prof@example.com" }),
    logTouch: (s) => logTouch(s.db, OWNER, s.id("jane"), touch),
    setStage: (s) => setStage(s.db, OWNER, s.id("jane"), "referral"),
    saveContactInfo: (s) => saveContactInfo(s.db, OWNER, s.id("jane"), { email: "jane@example.com", linkedin: "", connection: "" }),
    saveFirm: (s) => saveFirm(s.db, OWNER, firm),
    deleteFirm: (s) => deleteFirm(s.db, OWNER, "Known Firm"),
    deleteLetter: (s) => deleteLetter(s.db, OWNER, s.id("jane"), s.id("app")),
    applyUpdate: (s) => applyUpdate(s.db, OWNER, update({ items: [{ id: "app", status: "submitted" }] })),
  };
  for (const [name, write] of Object.entries(writes)) {
    const s = setup();
    s.raw.exec(`INSERT INTO hq_firms (name) VALUES ('Known Firm'); INSERT INTO hq_letters (referee_id, app_id) VALUES (${s.id("jane")}, ${s.id("app")})`);
    await write(s);
    assert.equal(s.all("SELECT * FROM hq_history").length, 1, name);
    assert.ok(s.all("SELECT * FROM hq_history_rows").length >= 1, name);
    assert.equal(s.all("SELECT * FROM changes").length, 1, name);
  }
});

const update = (over) => parseUpdate(JSON.stringify({ hq_update: 1, source: "career", ...over }));

test("a new referee arrives with their email and stage in one change", async () => {
  const s = setup();
  const id = await addReferee(s.db, OWNER, { title: "Prof Example", organization: "", email: "prof@example.com" });
  assert.deepEqual(s.all("SELECT email, is_referee, stage FROM hq_contacts WHERE item_id = ?", id), [{ email: "prof@example.com", is_referee: 1, stage: "to_contact" }]);
  assert.deepEqual(s.all("SELECT tbl FROM hq_history_rows ORDER BY id").map((r) => r.tbl), ["hq_items", "hq_contacts"]);
});

test("two items added in the same millisecond don't collide", async () => {
  const s = setup();
  const added = await Promise.all([1, 2, 3, 4].map((n) => saveItem(s.db, OWNER, null, fields({ title: `Task ${n}` }))));
  assert.equal(new Set(added).size, 4);
});

test("an update block with items and touches is one entry", async () => {
  const s = setup();
  await applyUpdate(s.db, "claude-connector", update({ items: [{ id: "app", status: "submitted" }], touches: [{ contact: "jane", ...touch }] }));
  const entries = s.all("SELECT batch, via, summary FROM hq_history");
  assert.equal(entries.length, 1);
  assert.match(entries[0].summary, /1 changed, 1 touch/);
  assert.deepEqual([...new Set(s.all("SELECT batch, tbl FROM hq_history_rows").map((r) => `${r.batch === entries[0].batch}:${r.tbl}`))].sort(), ["true:hq_contacts", "true:hq_items", "true:hq_touches"]);
  assert.equal(s.all("SELECT * FROM changes").length, 1);
});

test("an import is one entry without rows", async () => {
  const s = setup();
  await applyImport(s.db, OWNER, parseExport(JSON.stringify({ source: "career", items: [item("extra")] })), false);
  assert.deepEqual(s.all("SELECT via, summary FROM hq_history"), [{ via: "site", summary: "Imported the career export: 1 added, 0 updated" }]);
  assert.deepEqual(s.all("SELECT * FROM hq_history_rows"), []);
});

// --- undo and the review list -------------------------------------------------------------------

const CHAT = "claude-connector";
const lastBatch = (s) => s.all("SELECT batch FROM hq_history ORDER BY id DESC LIMIT 1")[0].batch;

test("undoing an edit puts every field back, timestamps included", async () => {
  const s = setup();
  s.raw.exec("UPDATE hq_items SET updated_at = '2026-11-01 00:00:00', edited_at = NULL");
  const before = dumpHq(s.raw);
  await saveItem(s.db, CHAT, s.id("app"), fields({ type: "application", title: "Changed", links: ["https://example.com"], deadline: "2027-01-05" }));
  const batch = lastBatch(s);
  await undoChange(s.db, OWNER, batch);
  assert.deepEqual(dumpHq(s.raw), before);
  assert.ok(s.all("SELECT undone_at FROM hq_history WHERE batch = ?", batch)[0].undone_at);
  assert.deepEqual(s.all("SELECT via, summary FROM hq_history ORDER BY id DESC LIMIT 1"), [{ via: "site", summary: 'Undid: Edited "Changed": title, organization, status Idea, deadline 2027-01-05, links' }]);
});

test("undoing a deletion brings back the item with its touches, letters, cells and links", async () => {
  const s = setup();
  await logTouch(s.db, OWNER, s.id("jane"), touch);
  await saveLetter(s.db, OWNER, s.id("jane"), s.id("program"), { status: "agreed" });
  await saveCell(s.db, OWNER, s.id("cv"), s.id("program"), { requirement: "required", status: "ready", note: "v2" });
  s.raw.exec(`INSERT INTO hq_journal (day, area, text, item_id) VALUES ('2026-12-01', 'people', 'Met Jane', ${s.id("jane")})`);
  for (const ext of ["jane", "program"]) {
    const before = dumpHq(s.raw);
    await deleteItem(s.db, OWNER, s.id(ext));
    assert.notDeepEqual(dumpHq(s.raw), before);
    await undoChange(s.db, OWNER, lastBatch(s));
    assert.deepEqual(dumpHq(s.raw), before, ext);
  }
});

test("undo is refused when the record changed since, and nothing is written", async () => {
  const s = setup();
  await setStatus(s.db, CHAT, s.id("app"), "submitted");
  const batch = lastBatch(s);
  await setStatus(s.db, OWNER, s.id("app"), "interview");
  const before = dumpHq(s.raw);
  await assert.rejects(undoChange(s.db, OWNER, batch), /changed again since/);
  assert.deepEqual(dumpHq(s.raw), before);
  assert.equal(s.all("SELECT * FROM hq_history").length, 2);
  assert.deepEqual(await changeConflicts(s.db, batch), [{ table: "hq_items", title: "Analyst", fields: [{ name: "status", saved: "submitted", now: "interview" }] }]);
});

test("two changes to one record undo newest first", async () => {
  const s = setup();
  const before = dumpHq(s.raw);
  await setStatus(s.db, CHAT, s.id("app"), "submitted");
  const first = lastBatch(s);
  await setStatus(s.db, CHAT, s.id("app"), "interview");
  await undoChange(s.db, OWNER, lastBatch(s));
  await undoChange(s.db, OWNER, first);
  assert.deepEqual(dumpHq(s.raw), before);
});

test("undoing a created item removes it, but is refused once something was added to it", async () => {
  const s = setup();
  const before = dumpHq(s.raw);
  await saveItem(s.db, CHAT, null, fields({ type: "contact", title: "New person" }));
  await undoChange(s.db, OWNER, lastBatch(s));
  assert.deepEqual(dumpHq(s.raw), before);

  const id = await saveItem(s.db, CHAT, null, fields({ type: "contact", title: "New person" }));
  const batch = lastBatch(s);
  await logTouch(s.db, OWNER, id, touch);
  await assert.rejects(undoChange(s.db, OWNER, batch), /added to this since/);
  assert.equal(s.all("SELECT * FROM hq_touches WHERE item_id = ?", id).length, 1);
  assert.equal(s.all("SELECT * FROM hq_items WHERE id = ?", id).length, 1);
});

test("an update block is undone as a whole", async () => {
  const s = setup();
  const before = dumpHq(s.raw);
  await applyUpdate(
    s.db,
    CHAT,
    update({
      items: [{ id: "app", status: "submitted" }, { id: "sam", type: "contact", title: "Sam Example", status: "idea", related_ids: ["app"] }],
      touches: [{ contact: "jane", ...touch }, { contact: "sam", ...touch }, { contact: "sam", ...touch, day: "2026-12-03", direction: "in" }],
      letters: [{ referee: "jane", app: "program", status: "requested" }],
      requirements: [{ doc: "cv", app: "program", status: "ready" }],
      firms: [{ name: "Example Bank", app_limit: 2 }],
    }),
  );
  await undoChange(s.db, OWNER, lastBatch(s));
  assert.deepEqual(dumpHq(s.raw), before);
});

test("a change can't be undone twice, and an import can't be undone", async () => {
  const s = setup();
  await setStatus(s.db, CHAT, s.id("app"), "submitted");
  const batch = lastBatch(s);
  await undoChange(s.db, OWNER, batch);
  await assert.rejects(undoChange(s.db, OWNER, batch), /already undone/);
  await applyImport(s.db, OWNER, parseExport(JSON.stringify({ source: "career", items: [item("extra")] })), false);
  await assert.rejects(undoChange(s.db, OWNER, lastBatch(s)), /can't be undone/);
  await assert.rejects(undoChange(s.db, OWNER, "nope"), /not found/);
});

test("undo says so when what the record belonged to is gone", async () => {
  const s = setup();
  await saveLetter(s.db, OWNER, s.id("jane"), s.id("program"), { status: "agreed" });
  await deleteLetter(s.db, CHAT, s.id("jane"), s.id("program"));
  const batch = lastBatch(s);
  await deleteItem(s.db, OWNER, s.id("program"));
  await assert.rejects(undoChange(s.db, OWNER, batch), (e) => e instanceof Invalid && /can't be put back/.test(e.message));
});

test("mark all seen covers only what was on the page", async () => {
  const s = setup();
  await setStatus(s.db, CHAT, s.id("app"), "submitted");
  await setStatus(s.db, CHAT, s.id("cv"), "done");
  const [newest] = await listChanges(s.db, { unseen: true });
  await setStatus(s.db, CHAT, s.id("program"), "researching");
  await markSeen(s.db, newest.id);
  const summaries = async () => (await listChanges(s.db, { unseen: true })).map((c) => c.summary);
  assert.deepEqual(await summaries(), ['Moved "Example MSc" from in_progress to researching']);
  await markSeen(s.db, 0); // never backwards
  assert.equal((await summaries()).length, 1);
});

test("site edits are listed but never unseen, and an undone change is no longer new", async () => {
  const s = setup();
  await setStatus(s.db, OWNER, s.id("cv"), "done");
  await setStatus(s.db, CHAT, s.id("app"), "submitted");
  assert.deepEqual((await listChanges(s.db, { unseen: true })).map((c) => c.via), ["chat"]);
  await undoChange(s.db, OWNER, lastBatch(s));
  assert.deepEqual(await listChanges(s.db, { unseen: true }), []);
  assert.deepEqual((await listChanges(s.db, {})).map((c) => [c.via, c.undoable]), [["site", true], ["chat", false], ["site", true]]);
});

test("a journal entry's text is shown with its change", async () => {
  const s = setup();
  await record(s.db, CHAT, "Added a journal entry to Health", [s.db.prepare("INSERT INTO hq_journal (day, area, text) VALUES ('2026-12-01', 'health', ?)").bind("Slept better ".repeat(30))]);
  const [c] = await listChanges(s.db, {});
  assert.equal(c.area, "health");
  assert.equal(c.detail.length, 200);
  assert.match(c.detail, /^Slept better/);
});

test("history older than 180 days is pruned with its rows; 180 days exactly stays", async () => {
  const s = setup();
  for (const ext of ["app", "cv", "program"]) await setStatus(s.db, CHAT, s.id(ext), "done");
  const batches = s.all("SELECT batch FROM hq_history ORDER BY id").map((r) => r.batch);
  const age = (batch, at) => s.raw.prepare("UPDATE hq_history SET at = ? WHERE batch = ?").run(at, batch);
  age(batches[0], "2026-06-24 23:59:59"); // 181 days before 22 Dec
  age(batches[1], "2026-06-25 00:00:00"); // 180
  assert.equal(await pruneHistory(s.db, "2026-12-22"), 1);
  assert.deepEqual(s.all("SELECT batch FROM hq_history ORDER BY id").map((r) => r.batch), batches.slice(1));
  assert.deepEqual([...new Set(s.all("SELECT batch FROM hq_history_rows ORDER BY id").map((r) => r.batch))], batches.slice(1));
});

// Two saves on one contact in the same second must still be told apart.
const contact = (s, id) => s.all("SELECT stage, follow_up, is_referee FROM hq_contacts WHERE item_id = ?", id)[0];
const refusedAndUnchanged = async (s, batch) => {
  const before = dumpHq(s.raw);
  await assert.rejects(undoChange(s.db, OWNER, batch), Invalid);
  assert.deepEqual(dumpHq(s.raw), before);
};

test("a reply can't be undone once a later one was logged, even in the same stage", async () => {
  const s = setup();
  const jane = s.id("jane");
  const reply = { ...touch, direction: "in", summary: "Yes" };
  await logTouch(s.db, OWNER, jane, touch);
  const written = dumpHq(s.raw);
  await logTouch(s.db, CHAT, jane, reply);
  const first = lastBatch(s);
  await logTouch(s.db, OWNER, jane, { ...reply, summary: "And another" });
  const second = lastBatch(s);
  await refusedAndUnchanged(s, first);
  assert.equal(contact(s, jane).stage, "replied");
  assert.deepEqual((await changeConflicts(s.db, first)).map((c) => c.fields), [[{ name: "contact log", saved: "nothing later", now: "something was logged since" }]]);
  // Newest first still works.
  await undoChange(s.db, OWNER, second);
  await undoChange(s.db, OWNER, first);
  assert.deepEqual(dumpHq(s.raw), written);
});

test("undoing the first touch or letter never takes a contact's row from a later one", async () => {
  const s = setup();
  const jane = s.id("jane");
  s.raw.exec("DELETE FROM hq_contacts");
  await logTouch(s.db, CHAT, jane, { ...touch, direction: "in" });
  const touched = lastBatch(s);
  await logTouch(s.db, OWNER, jane, { ...touch, direction: "in" });
  await refusedAndUnchanged(s, touched);

  s.raw.exec("DELETE FROM hq_touches; DELETE FROM hq_contacts");
  await saveLetter(s.db, CHAT, jane, s.id("program"), { status: "agreed" });
  const created = lastBatch(s);
  await saveLetter(s.db, OWNER, jane, s.id("app"), { status: "agreed" });
  await refusedAndUnchanged(s, created);
  assert.equal(contact(s, jane).is_referee, 1);
});

test("a referee keeps the flag while another letter needs it", async () => {
  const s = setup();
  const jane = s.id("jane");
  await saveLetter(s.db, CHAT, jane, s.id("program"), { status: "agreed" }); // the contact row was already there
  const first = lastBatch(s);
  await saveLetter(s.db, OWNER, jane, s.id("app"), { status: "agreed" });
  await refusedAndUnchanged(s, first);
});

test("undoing an undo puts the change back, and it no longer counts as undone", async () => {
  const s = setup();
  const undone = (batch) => s.all("SELECT undone_at FROM hq_history WHERE batch = ?", batch)[0].undone_at !== null;
  await setStatus(s.db, CHAT, s.id("app"), "submitted");
  const edit = lastBatch(s);
  await undoChange(s.db, OWNER, edit);
  const undo = lastBatch(s);
  await undoChange(s.db, OWNER, undo);
  const redo = lastBatch(s);
  assert.equal(s.all("SELECT status FROM hq_items WHERE ext_id = 'app'")[0].status, "submitted");
  assert.deepEqual([edit, undo, redo].map(undone), [false, true, false]);
  assert.match(s.all("SELECT summary FROM hq_history WHERE batch = ?", redo)[0].summary, /^Put back: Moved "Analyst"/);
  await undoChange(s.db, OWNER, redo);
  assert.equal(s.all("SELECT status FROM hq_items WHERE ext_id = 'app'")[0].status, "in_progress");
  assert.deepEqual([edit, undo, redo].map(undone), [true, false, true]);
});
