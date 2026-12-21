// Files in HQ: storing them, their versions, and what undo does with them.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createHash } from "node:crypto";

import { deleteItem } from "../src/lib/hq-db.ts";
import { FILE_TYPES, MAX_BYTES, MAX_TEXT, extOf } from "../src/lib/hq-file-kinds.ts";
import { addVersion, isStoreOnly, listDocuments, pruneFiles, readText, readableVersions, searchTexts, setStoreOnly, storeFile, versions } from "../src/lib/hq-files.ts";
import { pruneHistory, record, undoChange } from "../src/lib/hq-history.ts";
import { matrix, saveCell } from "../src/lib/hq-track.ts";
import { applyUpdate, parseUpdate } from "../src/lib/hq-update.ts";
import { cellFromForm, filtersFrom, importSql, parseExport } from "../src/lib/hq.ts";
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

const sha = (text) => createHash("sha256").update(text).digest("hex");
/** Stores `content` and adds it as a version, as an upload does. */
async function put(s, to, content, over = {}) {
  const name = over.name ?? "cv.txt";
  const key = await storeFile(s.db, s.bucket, { ext: extOf(name), size: Buffer.byteLength(content), sha256: sha(content), body: new Response(content).body });
  return addVersion(s.db, over.who ?? OWNER, to, { key, name, note: over.note, text: over.text ?? content });
}
const entries = (s) => s.all("SELECT summary FROM hq_history ORDER BY id").map((e) => e.summary);

test("only the listed kinds of file are taken", () => {
  assert.equal(extOf("CV.PDF"), "pdf");
  assert.equal(extOf("my.notes.md"), "md");
  for (const name of ["a.html", "a.svg", "a", "a.exe", ".pdf", ""]) assert.throws(() => extOf(name), Invalid, name);
  assert.deepEqual(Object.keys(FILE_TYPES).sort(), ["doc", "docx", "gif", "heic", "jpeg", "jpg", "md", "pdf", "png", "txt", "webp"]);
  assert.equal(FILE_TYPES.md.mime, "text/plain; charset=utf-8");
  assert.deepEqual(Object.keys(FILE_TYPES).filter((e) => !FILE_TYPES[e].inline).sort(), ["doc", "docx", "heic"]);
});

test("a file is noted before it is stored, so a failed upload can be cleaned up", async () => {
  const s = setup();
  const file = { ext: "txt", size: 1, sha256: sha("x"), body: "x" };
  const down = { ...s.bucket, put: async () => { throw new Error("network"); } };
  await assert.rejects(storeFile(s.db, down, file), (e) => e instanceof Invalid && /didn't arrive/.test(e.message));
  await assert.rejects(storeFile(s.db, s.bucket, { ...file, sha256: sha("y") }), Invalid);
  await assert.rejects(storeFile(s.db, s.bucket, { ...file, size: 2 }), Invalid);
  assert.equal(s.all("SELECT * FROM hq_blobs").length, 3);
  for (const bad of [{ size: 0 }, { size: MAX_BYTES + 1 }, { size: 1.5 }, { sha256: "abc" }, { ext: "html" }]) {
    await assert.rejects(storeFile(s.db, s.bucket, { ...file, ...bad }), Invalid, JSON.stringify(bad));
  }
  assert.equal(s.all("SELECT * FROM hq_blobs").length, 3); // refused before anything was written
});

test("versions count up and are never overwritten", async () => {
  const s = setup();
  assert.deepEqual((await put(s, { item: s.id("cv") }, "one")).number, 1);
  const two = await put(s, { item: s.id("cv") }, "two", { note: "Shorter" });
  assert.deepEqual([two.item, two.number, two.same], [s.id("cv"), 2, false]);
  assert.equal(s.bucket.objects.size, 2);
  assert.deepEqual(s.all("SELECT number, name, note, who FROM hq_files ORDER BY number"), [
    { number: 1, name: "cv.txt", note: "", who: OWNER }, { number: 2, name: "cv.txt", note: "Shorter", who: OWNER },
  ]);
  assert.deepEqual(entries(s), ['Added version 1 of "CV"', 'Added version 2 of "CV"']);
});

test("a new document and its first file are one change", async () => {
  const s = setup();
  const before = dumpHq(s.raw);
  const { item, number } = await put(s, { title: " Passport scan ", area: "health", storeOnly: true }, "x");
  assert.equal(number, 1);
  assert.deepEqual(s.all("SELECT type, title, status, area FROM hq_items WHERE id = ?", item), [{ type: "document", title: "Passport scan", status: "done", area: "health" }]);
  assert.deepEqual(s.all("SELECT * FROM hq_documents"), [{ item_id: item, store_only: 1 }]);
  assert.deepEqual(entries(s), ['Added the document "Passport scan"']);
  await undoChange(s.db, OWNER, s.lastBatch());
  assert.deepEqual(dumpHq(s.raw), before);
  for (const bad of [{ title: " " }, { title: "x".repeat(301) }, { title: "X", area: "nowhere" }]) await assert.rejects(put(s, bad, "y"), Invalid);
});

test("the same file twice in a row adds nothing", async () => {
  const s = setup();
  const first = await put(s, { item: s.id("cv") }, "one");
  assert.deepEqual(await put(s, { item: s.id("cv") }, "one"), { ...first, same: true });
  assert.equal(entries(s).length, 1);
  await put(s, { item: s.id("cv") }, "two");
  assert.equal((await put(s, { item: s.id("cv") }, "one")).number, 3); // going back to an old one is a new version
});

test("text is cut at the limit and says so; no text means Claude can't read it", async () => {
  const s = setup();
  const state = (n) => s.all("SELECT b.text, b.text_state FROM hq_files f JOIN hq_blobs b ON b.key = f.key WHERE f.number = ?", n)[0];
  await put(s, { item: s.id("cv") }, "a", { text: "x".repeat(MAX_TEXT + 1) });
  assert.deepEqual([state(1).text.length, state(1).text_state], [MAX_TEXT, "cut"]);
  await put(s, { item: s.id("cv") }, "b", { text: "x".repeat(MAX_TEXT - 1) + "\u{1F600}" });
  assert.deepEqual([state(2).text, state(2).text_state], ["x".repeat(MAX_TEXT - 1), "cut"]);
  await put(s, { item: s.id("cv") }, "c", { text: " \n " });
  assert.deepEqual(state(3), { text: "", text_state: "none" });
  await put(s, { item: s.id("cv") }, "d", { text: "Read me" });
  assert.deepEqual(state(4), { text: "Read me", text_state: "ok" });
});

test("a version needs a document, a stored file, and a key used once", async () => {
  const s = setup();
  await assert.rejects(put(s, { item: s.id("task") }, "x"), Invalid);
  await assert.rejects(put(s, { item: 99999 }, "x"), Invalid);
  const file = { name: "cv.txt", text: "x" };
  await assert.rejects(addVersion(s.db, OWNER, { item: s.id("cv") }, { ...file, key: "nope" }), Invalid);
  await put(s, { item: s.id("cv") }, "x");
  const { key } = s.all("SELECT key FROM hq_files")[0];
  await assert.rejects(addVersion(s.db, OWNER, { item: s.id("essay") }, { ...file, key }), Invalid);
  await assert.rejects(put(s, { item: s.id("cv") }, "z", { note: "n".repeat(501) }), Invalid);
  assert.equal(s.all("SELECT * FROM hq_files").length, 1);
});

test("store only is a recorded switch on a document", async () => {
  const s = setup();
  const before = dumpHq(s.raw);
  await setStoreOnly(s.db, OWNER, s.id("cv"), true);
  assert.deepEqual(s.all("SELECT * FROM hq_documents"), [{ item_id: s.id("cv"), store_only: 1 }]);
  assert.deepEqual(entries(s), ['"CV" is now store only']);
  await undoChange(s.db, OWNER, s.lastBatch());
  assert.deepEqual(dumpHq(s.raw), before);
  await setStoreOnly(s.db, OWNER, s.id("cv"), true);
  await setStoreOnly(s.db, OWNER, s.id("cv"), false);
  assert.equal(entries(s).at(-1), 'Claude can read "CV" again');
  await assert.rejects(setStoreOnly(s.db, OWNER, s.id("task"), true), Invalid);
});

test("versions and documents are listed without their text", async () => {
  const s = setup();
  await put(s, { item: s.id("cv") }, "one", { text: "" });
  await put(s, { item: s.id("cv") }, "two!", { note: "Shorter" });
  const list = await versions(s.db, s.id("cv"));
  assert.deepEqual(list.map((v) => [v.number, v.name, v.ext, v.size, v.note, v.text_state, v.text_length]), [[2, "cv.txt", "txt", 4, "Shorter", "ok", 4], [1, "cv.txt", "txt", 3, "", "none", 0]]);
  assert.ok(list.every((v) => !("text" in v)));
  const { item } = await put(s, { title: "Scan", area: "health", storeOnly: true }, "x");
  s.raw.exec("UPDATE hq_files SET created_at = '2026-12-01 00:00:00' WHERE item_id != " + item);
  const docs = await listDocuments(s.db);
  assert.deepEqual(docs.map((d) => [d.title, d.area, d.store_only, d.versions, d.latest?.number ?? null]), [["Scan", "health", true, 1, 1], ["CV", "career", false, 2, 2], ["Essay", "career", false, 0, null]]);
  assert.deepEqual((await listDocuments(s.db, { area: "health" })).map((d) => d.title), ["Scan"]);
  assert.deepEqual((await listDocuments(s.db, { withFiles: true })).map((d) => d.title), ["Scan", "CV"]);
});

test("text is read in parts that join up to the whole", async () => {
  const s = setup();
  const whole = "简历\u{1F600} abc\n".repeat(5_625); // 45,000 characters, emoji counted as one
  await put(s, { item: s.id("cv") }, "x", { text: whole });
  const stored = whole.trim();
  let from = 0;
  const parts = [];
  const nexts = [];
  while (from !== null) {
    const r = await readText(s.db, s.id("cv"), null, from, 20_000);
    parts.push(r.text);
    nexts.push(r.next);
    from = r.next;
  }
  assert.deepEqual(nexts, [20_000, 40_000, null]);
  assert.equal(parts.join(""), stored);
  await put(s, { item: s.id("cv") }, "y", { text: "Second" });
  assert.deepEqual([(await readText(s.db, s.id("cv"), null, 0, 100)).text, (await readText(s.db, s.id("cv"), 1, 0, 2)).text], ["Second", "简历"]);
  await assert.rejects(readText(s.db, s.id("cv"), 9, 0, 100), /no version 9/);
  await assert.rejects(readText(s.db, s.id("essay"), null, 0, 100), /no file/);
});

test("a store-only document gives the connector functions nothing", async () => {
  const s = setup();
  const cv = s.id("cv");
  await put(s, { item: cv }, "x", { name: "secretname.txt", note: "secretnote", text: "secrettext" });
  assert.equal((await searchTexts(s.db, "SECRET")).length, 1);
  await setStoreOnly(s.db, OWNER, cv, true);
  const closed = async () => {
    assert.equal(await isStoreOnly(s.db, cv), true);
    await assert.rejects(readText(s.db, cv, null, 0, 100), /store only/);
    for (const q of ["secretname", "secretnote", "secrettext"]) assert.deepEqual(await searchTexts(s.db, q), [], q);
    assert.deepEqual(await readableVersions(s.db, cv), []);
  };
  await closed();
  s.raw.exec("UPDATE hq_items SET type = 'note' WHERE id = " + cv);
  await closed();
  assert.equal((await versions(s.db, cv)).length, 1); // the owner's page still has it
});

test("search looks at the newest version only", async () => {
  const s = setup();
  await put(s, { item: s.id("cv") }, "x", { text: "Only the first mentions zebras." });
  await put(s, { item: s.id("cv") }, "y", { text: `${"a ".repeat(200)}Quant  Finance\nresearch${" b".repeat(200)}` });
  assert.deepEqual(await searchTexts(s.db, "zebras"), []);
  const [hit] = await searchTexts(s.db, "quant");
  assert.deepEqual([hit.item, hit.title, hit.number], [s.id("cv"), "CV", 2]);
  assert.match(hit.excerpt, /a a Quant Finance research b b/);
  assert.ok(hit.excerpt.length < 260);
  assert.deepEqual(await searchTexts(s.db, "quant", "health"), []);
  assert.equal((await searchTexts(s.db, "100%_")).length, 0);
});

const sent = (s, over = {}) => ({ requirement: "required", status: "uploaded", note: "", ...over });
test("a cell remembers the version that was sent", async () => {
  const s = setup();
  const [cv, program] = [s.id("cv"), s.id("program")];
  const file = () => s.all("SELECT f.number FROM hq_requirements c LEFT JOIN hq_files f ON f.id = c.file_id")[0].number;
  const one = await put(s, { item: cv }, "one");
  const two = await put(s, { item: cv }, "two");
  await saveCell(s.db, OWNER, cv, program, sent(s, { status: "drafting", file_id: null }));
  assert.equal(file(), null);
  await saveCell(s.db, OWNER, cv, program, sent(s, { file_id: null })); // turns uploaded, none chosen
  assert.equal(file(), 2);
  await put(s, { item: cv }, "three");
  await saveCell(s.db, OWNER, cv, program, sent(s, { note: "By post" }));
  assert.equal(file(), 2);
  assert.deepEqual((await matrix(s.db, filtersFrom(new URLSearchParams()))).cells[`${cv}:${program}`].file, { id: two.id, number: 2 });
  await saveCell(s.db, OWNER, cv, program, sent(s, { file_id: one.id }));
  assert.equal(file(), 1);
  await saveCell(s.db, OWNER, cv, program, sent(s, { file_id: null }));
  assert.equal(file(), null);
  const other = await put(s, { item: s.id("essay") }, "essay");
  await assert.rejects(saveCell(s.db, OWNER, cv, program, sent(s, { file_id: other.id })), Invalid);
  await saveCell(s.db, OWNER, s.id("essay"), program, sent(s)); // a new cell, straight to uploaded
  assert.equal(s.all("SELECT file_id FROM hq_requirements WHERE doc_id = ?", s.id("essay"))[0].file_id, other.id);
});

test("an update block that marks a cell uploaded records the version too", async () => {
  const s = setup();
  const { id } = await put(s, { item: s.id("cv") }, "one");
  const u = parseUpdate(JSON.stringify({ hq_update: 1, source: "career", requirements: [{ doc: "cv", app: "program", status: "uploaded" }] }));
  await applyUpdate(s.db, CHAT, u);
  assert.equal(s.all("SELECT file_id FROM hq_requirements")[0].file_id, id);
});

test("the checklist form can name a version, clear it, or leave it alone", () => {
  const form = (over) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ requirement: "required", status: "ready", note: "", ...over })) f.set(k, v);
    return cellFromForm(f).file_id;
  };
  assert.deepEqual([form({}), form({ file: "" }), form({ file: "12" })], [undefined, null, 12]);
  for (const bad of ["x", "-1", "1.5"]) assert.throws(() => form({ file: bad }), Invalid);
});

test("the checklist lists each document's versions, newest first", async () => {
  const s = setup();
  const [cv, essay, program] = [s.id("cv"), s.id("essay"), s.id("program")];
  const one = await put(s, { item: cv }, "one");
  const two = await put(s, { item: cv }, "two");
  const other = await put(s, { title: "Not on the checklist" }, "x");
  await saveCell(s.db, OWNER, cv, program, sent(s));
  await saveCell(s.db, OWNER, essay, program, sent(s, { status: "drafting" }));
  const m = await matrix(s.db, filtersFrom(new URLSearchParams()));
  assert.deepEqual(m.files, { [cv]: [{ id: two.id, number: 2 }, { id: one.id, number: 1 }] });
  assert.ok(!(other.item in m.files));
  assert.deepEqual([m.cells[`${cv}:${program}`].file, m.cells[`${essay}:${program}`].file], [{ id: two.id, number: 2 }, null]);
});

test("clean-up removes only files nothing can bring back", async () => {
  const s = setup();
  const file = (text) => ({ ext: "txt", size: Buffer.byteLength(text), sha256: sha(text), body: text });
  const keyOf = (item) => s.all("SELECT key FROM hq_files WHERE item_id = ?", item)[0].key;
  await put(s, { item: s.id("cv") }, "in use");
  const used = keyOf(s.id("cv"));
  await put(s, { item: s.id("essay") }, "deleted 10 days ago");
  const deleted = keyOf(s.id("essay"));
  await deleteItem(s.db, OWNER, s.id("essay"));
  const { item } = await put(s, { title: "Long gone" }, "deleted 200 days ago");
  const gone = keyOf(item);
  await deleteItem(s.db, OWNER, item);
  const recent = await storeFile(s.db, s.bucket, file("an hour ago"));
  const unfinished = await storeFile(s.db, s.bucket, file("two days ago"));
  s.raw.exec("UPDATE hq_blobs SET created_at = datetime('now', '-200 days')");
  s.raw.prepare("UPDATE hq_blobs SET created_at = datetime('now', '-1 hour') WHERE key = ?").run(recent);
  s.raw.prepare("UPDATE hq_blobs SET created_at = datetime('now', '-2 days') WHERE key = ?").run(unfinished);
  s.raw.exec("UPDATE hq_history SET at = datetime('now', '-10 days')");
  s.raw.prepare("UPDATE hq_history SET at = datetime('now', '-200 days') WHERE batch IN (SELECT batch FROM hq_history_rows WHERE instr(COALESCE(before, after), ?) > 0)").run(gone);

  assert.equal(await pruneFiles(s.db, s.bucket), 1); // the change that could bring "Long gone" back is still there
  assert.deepEqual([...s.bucket.objects.keys()].sort(), [used, deleted, gone, recent].sort());
  await pruneHistory(s.db, new Date().toISOString().slice(0, 10));
  assert.equal(await pruneFiles(s.db, s.bucket), 1);
  assert.deepEqual([...s.bucket.objects.keys()].sort(), [used, deleted, recent].sort());
  assert.deepEqual(s.all("SELECT key FROM hq_blobs").map((b) => b.key).sort(), [used, deleted, recent].sort());
  assert.equal(await pruneFiles(s.db, s.bucket), 0);

  await undoChange(s.db, OWNER, s.all("SELECT batch FROM hq_history WHERE summary LIKE '%Essay%' ORDER BY id DESC")[0].batch);
  assert.equal((await readText(s.db, s.id("essay"), null, 0, 100)).text, "deleted 10 days ago");
});

test("if storage fails, the row stays for the next run; a run takes at most 100", async () => {
  const s = setup();
  for (let i = 0; i < 101; i++) blob(s, `k${i}`);
  s.raw.exec("UPDATE hq_blobs SET created_at = datetime('now', '-2 days')");
  const down = { ...s.bucket, delete: async () => { throw new Error("storage is down"); } };
  await assert.rejects(pruneFiles(s.db, down), /storage is down/);
  assert.equal(s.all("SELECT * FROM hq_blobs").length, 101);
  assert.deepEqual([await pruneFiles(s.db, s.bucket), await pruneFiles(s.db, s.bucket)], [100, 1]);
});

test("uploading the same file again gives a version its text when it had none", async () => {
  const s = setup();
  const cv = { item: s.id("cv") };
  await put(s, cv, "bytes", { text: "" });
  const again = await put(s, cv, "bytes", { text: "Now read" });
  assert.deepEqual([again.number, again.same, again.readable], [1, true, true]);
  assert.equal((await readText(s.db, cv.item, null, 0, 100)).text, "Now read");
  assert.equal(entries(s).length, 1);
  const third = await put(s, cv, "bytes", { text: "Other words" }); // text that is there stays
  assert.deepEqual([third.same, third.readable], [true, false]);
  assert.equal((await readText(s.db, cv.item, null, 0, 100)).text, "Now read");
});

test("an upload left for half a day must be sent again, so the clean-up can't take it while it is saved", async () => {
  const s = setup();
  const key = await storeFile(s.db, s.bucket, { ext: "txt", size: 1, sha256: sha("x"), body: "x" });
  s.raw.exec("UPDATE hq_blobs SET created_at = datetime('now', '-13 hours')");
  await assert.rejects(addVersion(s.db, OWNER, { item: s.id("cv") }, { key, name: "cv.txt", text: "x" }), /Upload the file again/);
  s.raw.exec("UPDATE hq_blobs SET created_at = datetime('now', '-11 hours')");
  assert.equal((await addVersion(s.db, OWNER, { item: s.id("cv") }, { key, name: "cv.txt", text: "x" })).number, 1);
});
