// Files in HQ: storing them, their versions, and what undo does with them.
import assert from "node:assert/strict";
import { test } from "node:test";

import { deleteItem } from "../src/lib/hq-db.ts";
import { record, undoChange } from "../src/lib/hq-history.ts";
import { importSql, parseExport } from "../src/lib/hq.ts";
import { Invalid } from "../src/lib/validate.ts";
import { dumpHq, fakeBucket, freshDb, migration } from "./d1-shim.mjs";

const OWNER = "owner@example.com";
const CHAT = "claude-connector";

function setup() {
  const { raw, db } = freshDb();
  const items = [
    { id: "cv", type: "document", title: "CV", status: "in_progress" },
    { id: "essay", type: "document", title: "Essay", status: "idea" },
    { id: "program", type: "program", title: "Example MSc", status: "in_progress" },
    { id: "task", type: "task", title: "Example task", status: "idea" },
  ];
  raw.exec(importSql(parseExport(JSON.stringify({ source: "career", items })), { overwrite: false, now: "2026-12-01 01:00:00" }));
  const id = (ext) => raw.prepare("SELECT id FROM hq_items WHERE ext_id = ?").get(ext).id;
  const all = (sql, ...args) => raw.prepare(sql).all(...args).map((r) => ({ ...r }));
  const lastBatch = () => all("SELECT batch FROM hq_history ORDER BY id DESC LIMIT 1")[0].batch;
  return { raw, db, id, all, lastBatch, bucket: fakeBucket() };
}

/** A blob and a version of it, written the plain way, for the tests of the tables themselves. */
const blob = (s, key, text = "") => s.raw.prepare("INSERT INTO hq_blobs (key, ext, size, sha256, text, text_state) VALUES (?, 'txt', 1, ?, ?, 'ok')").run(key, key, text);
const version = (s, item, number, key) =>
  s.db.prepare("INSERT INTO hq_files (item_id, number, key, name, who) VALUES (?, ?, ?, 'cv.txt', 'x')").bind(item, number, key);
const cell = (s, doc, app, file) =>
  s.db.prepare("INSERT INTO hq_requirements (doc_id, app_id, status, file_id) VALUES (?, ?, 'uploaded', (SELECT id FROM hq_files WHERE key = ?))").bind(doc, app, file);

test("0006 keeps existing checklist cells, and a change recorded before it can still be undone", async () => {
  const s = freshDb(["0001_initial.sql", "0002_treasury.sql", "0003_hq.sql", "0004_hq_phase2.sql", "0005_hq_areas.sql"]);
  s.raw.exec("INSERT INTO hq_items (id, source, ext_id, type, title, status) VALUES (1, 'career', 'd', 'document', 'CV', 'idea'), (2, 'career', 'p', 'program', 'Example MSc', 'idea')");
  s.raw.exec("INSERT INTO hq_requirements (doc_id, app_id, status) VALUES (1, 2, 'drafting')");
  await record(s.db, CHAT, "Checklist", [s.db.prepare("UPDATE hq_requirements SET status = 'ready'")]);
  s.raw.exec(migration("0006_hq_files.sql"));
  const cells = () => s.raw.prepare("SELECT status, file_id FROM hq_requirements").all().map((r) => ({ ...r }));
  assert.deepEqual(cells(), [{ status: "ready", file_id: null }]);
  await undoChange(s.db, OWNER, s.raw.prepare("SELECT batch FROM hq_history").get().batch);
  assert.deepEqual(cells(), [{ status: "drafting", file_id: null }]);
});

test("a version and its undo leave HQ exactly as it was, and the stored text stays", async () => {
  const s = setup();
  blob(s, "k1", "Text");
  const before = dumpHq(s.raw);
  await record(s.db, OWNER, "Added version 1", [version(s, s.id("cv"), 1, "k1")]);
  const batch = s.lastBatch();
  assert.equal(s.all("SELECT area FROM hq_history")[0].area, "career");
  await undoChange(s.db, OWNER, batch);
  assert.deepEqual(dumpHq(s.raw), before);
  assert.equal(s.all("SELECT * FROM hq_blobs").length, 1);
});

test("undoing the first upload is refused once a second version was added, or a cell points to it", async () => {
  const s = setup();
  blob(s, "k1");
  blob(s, "k2");
  await record(s.db, CHAT, "New document", [
    s.db.prepare("INSERT INTO hq_items (id, source, ext_id, type, title, status) VALUES (900, 'manual', 'new', 'document', 'New', 'done')"),
    s.db.prepare("INSERT INTO hq_documents (item_id, store_only) VALUES (900, 0)"),
    version(s, 900, 1, "k1"),
  ]);
  const first = s.lastBatch();
  await record(s.db, OWNER, "Added version 2", [version(s, 900, 2, "k2")]);
  const second = s.lastBatch();
  await assert.rejects(undoChange(s.db, OWNER, first), /added to this since/);
  await record(s.db, OWNER, "Checklist", [cell(s, 900, s.id("program"), "k2")]);
  await assert.rejects(undoChange(s.db, OWNER, second), /added to this since/);
  assert.equal(s.all("SELECT * FROM hq_files").length, 2);
});

test("deleting a document and undoing it brings back versions, the store-only switch and the cells that used them", async () => {
  const s = setup();
  const cv = s.id("cv");
  blob(s, "k1");
  s.raw.exec(`INSERT INTO hq_documents (item_id, store_only) VALUES (${cv}, 1)`);
  await version(s, cv, 1, "k1").run();
  await cell(s, cv, s.id("program"), "k1").run();
  const before = dumpHq(s.raw);
  await deleteItem(s.db, OWNER, cv);
  assert.equal(s.all("SELECT * FROM hq_files").length + s.all("SELECT * FROM hq_requirements").length, 0);
  await undoChange(s.db, OWNER, s.lastBatch());
  assert.deepEqual(dumpHq(s.raw), before);
  assert.notEqual(s.all("SELECT file_id FROM hq_requirements")[0].file_id, null);
});

test("a file's text is never copied into the history", async () => {
  const s = setup();
  blob(s, "k1", "SECRET-TEXT");
  await record(s.db, OWNER, "Added version 1", [version(s, s.id("cv"), 1, "k1"), s.db.prepare("UPDATE hq_blobs SET text = text || '!'")]);
  await deleteItem(s.db, OWNER, s.id("cv"));
  assert.ok(s.all("SELECT before, after FROM hq_history_rows").length > 1);
  assert.ok(!JSON.stringify(s.all("SELECT before, after FROM hq_history_rows")).includes("SECRET-TEXT"));
});
