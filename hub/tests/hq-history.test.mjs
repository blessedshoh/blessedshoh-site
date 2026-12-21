// HQ's history: what a write changed, so it can be reviewed and undone.
import assert from "node:assert/strict";
import { test } from "node:test";

import { HISTORY_TABLES, historyTriggersSql, record } from "../src/lib/hq-history.ts";
import { importSql, parseExport } from "../src/lib/hq.ts";
import { freshDb, migration } from "./d1-shim.mjs";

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

test("the migration's triggers are the ones the code describes", () => {
  assert.ok(migration("0005_hq_areas.sql").replace(/\r\n/g, "\n").includes(historyTriggersSql()));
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
