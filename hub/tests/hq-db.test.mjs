// HQ's database code, run unchanged against the real migrations in Node's built-in SQLite
// through a small adapter with D1's interface (prepare / bind / all / first / run / batch).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { boardItems, dashboard, dateEntries, deleteItem, getItem, importExport, listItems, saveItem, setStatus } from "../src/lib/hq-db.ts";
import { filtersFrom, importSql, parseExport } from "../src/lib/hq.ts";

const migration = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

/** The part of D1's API the hub uses, over node:sqlite. */
function d1(db) {
  const returnsRows = (sql) => /^\s*(SELECT|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const statement = (sql, args = []) => ({
    sql,
    args,
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => ({ meta: db.prepare(sql).run(...args) }),
  });
  return {
    prepare: (sql) => statement(sql),
    batch: async (list) => {
      db.exec("BEGIN");
      try {
        const out = list.map((s) => ({ results: returnsRows(s.sql) ? db.prepare(s.sql).all(...s.args) : (db.prepare(s.sql).run(...s.args), []) }));
        db.exec("COMMIT");
        return out;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

const TODAY = "2026-12-03";
const item = (id, over = {}) => ({
  id, type: "application", title: id, organization: "", status: "in_progress", priority: "medium",
  dates: { deadline: "", submitted: "", decision: "", event: "" }, links: [], details: "", next_action: "",
  related_ids: [], source_chat: "", ...over,
});

function seeded() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(migration("0001_initial.sql"));
  raw.exec(migration("0003_hq.sql"));
  const masters = [
    item("late-app", { dates: { deadline: "2026-12-01" }, next_action: "Submit now", priority: "high" }),
    item("late-but-submitted", { status: "submitted", dates: { deadline: "2026-11-20" } }),
    item("due-soon", { dates: { deadline: "2026-12-05" }, next_action: "Finish essay", priority: "high", related_ids: ["letters"] }),
    item("letters", { type: "deadline", dates: { deadline: "2027-01-22" }, status: "idea" }),
    item("far-away", { type: "program", status: "researching", dates: { deadline: "2027-03-01" } }),
    item("dropped-one", { type: "program", status: "dropped", dates: { deadline: "2026-12-10" }, next_action: "Ignore me" }),
  ];
  const career = [
    item("chat", { type: "contact", status: "submitted", dates: { event: "2026-12-04" }, next_action: "Prepare questions" }),
    item("decision-day", { status: "interview", dates: { decision: "2026-12-20" }, details: "UNCONFIRMED: date from a recruiter" }),
    item("a-task", { type: "task", status: "idea", next_action: "Low thing", priority: "low" }),
  ];
  raw.exec(importSql(parseExport(JSON.stringify({ source: "masters", items: masters })), { overwrite: false, now: "2026-12-03 01:00:00" }));
  raw.exec(importSql(parseExport(JSON.stringify({ source: "career", items: career })), { overwrite: false, now: "2026-12-03 01:00:00" }));
  return { raw, db: d1(raw) };
}

const f = (qs = "") => filtersFrom(new URLSearchParams(qs));
const titles = (rows) => rows.map((r) => r.title);

test("the dashboard: overdue means a missed deadline on something still open", async () => {
  const { db } = seeded();
  const data = await dashboard(db, f(), TODAY);
  assert.deepEqual(titles(data.overdue), ["late-app"]);
});

test("the dashboard: coming up lists open deadlines, events and decisions in date order", async () => {
  const { db } = seeded();
  const data = await dashboard(db, f(), TODAY);
  assert.deepEqual(
    data.upcoming.map((e) => `${e.day} ${e.field} ${e.title}`),
    ["2026-12-04 event chat", "2026-12-05 deadline due-soon", "2026-12-20 decision decision-day"],
  );
  assert.equal(data.horizon, "2027-01-02");
});

test("the dashboard: next actions put high priority first and skip closed items", async () => {
  const { db } = seeded();
  const data = await dashboard(db, f(), TODAY);
  assert.deepEqual(titles(data.nextActions), ["late-app", "due-soon", "chat", "a-task"]);
  assert.equal(data.unconfirmed, 1);
  assert.equal(data.statusCounts.reduce((n, r) => n + r.n, 0), 9);
});

test("the dashboard follows the source and type filters", async () => {
  const { db } = seeded();
  const career = await dashboard(db, f("source=career"), TODAY);
  assert.deepEqual(career.overdue, []);
  assert.deepEqual(career.upcoming.map((e) => e.title), ["chat", "decision-day"]);
  const contacts = await dashboard(db, f("type=contact"), TODAY);
  assert.deepEqual(titles(contacts.nextActions), ["chat"]);
});

test("the board defaults to applications, programs and scholarships, in pipeline order", async () => {
  const { db } = seeded();
  const cards = await boardItems(db, f());
  assert.ok(cards.every((c) => ["application", "program", "scholarship"].includes(c.type)));
  assert.deepEqual([...new Set(cards.map((c) => c.status))], ["researching", "in_progress", "submitted", "interview", "dropped"]);
  assert.deepEqual(titles(await boardItems(db, f("type=contact"))), ["chat"]);
});

test("the calendar gets every date field inside its range", async () => {
  const { db } = seeded();
  const entries = await dateEntries(db, f(), "2026-11-30", "2027-01-03");
  assert.deepEqual(
    entries.map((e) => `${e.day}:${e.title}`),
    ["2026-12-01:late-app", "2026-12-04:chat", "2026-12-05:due-soon", "2026-12-10:dropped-one", "2026-12-20:decision-day"],
  );
});

test("items list and sorts; search works through the shared filter", async () => {
  const { db } = seeded();
  assert.equal((await listItems(db, f())).length, 9);
  assert.equal((await listItems(db, f("q=essay")))[0].title, "due-soon");
  const byPriority = await listItems(db, f("source=career"), "priority");
  assert.equal(byPriority.at(-1).title, "a-task");
});

test("an item comes with the items linked to it, from either side", async () => {
  const { db } = seeded();
  const all = await listItems(db, f());
  const letters = all.find((i) => i.title === "letters");
  const found = await getItem(db, letters.id);
  assert.deepEqual(found.related.map((r) => r.title), ["due-soon"]);
  assert.equal(await getItem(db, 99999), null);
});

test("editing marks the item as edited and logs the change; a re-import then leaves it alone", async () => {
  const { raw, db } = seeded();
  const target = (await listItems(db, f("q=far-away")))[0];
  await setStatus(db, "me@example.com", target.id, "in_progress");
  const after = (await getItem(db, target.id)).item;
  assert.equal(after.status, "in_progress");
  assert.ok(after.edited_at);
  const log = raw.prepare("SELECT who, area, summary FROM changes ORDER BY id DESC LIMIT 1").get();
  assert.deepEqual({ ...log }, { who: "me@example.com", area: "hq", summary: 'Moved "far-away" from researching to in_progress' });
  // An import stamped later than the edit, carrying the old status, must not undo it...
  raw.exec("UPDATE hq_items SET edited_at = '2026-12-03 02:00:00' WHERE id = " + target.id);
  raw.exec(importSql(parseExport(JSON.stringify({ source: "masters", items: [item("far-away", { type: "program", status: "researching" })] })), { overwrite: false, now: "2026-12-03 03:00:00" }));
  // ...because imported_at only moves when the row is actually written.
  assert.equal((await getItem(db, target.id)).item.status, "in_progress");
});

test("a manual item is added, saved and deleted, with its links", async () => {
  const { raw, db } = seeded();
  const input = {
    type: "task", title: "Call the registrar", organization: "Example University", status: "idea", priority: "high",
    deadline: "2026-12-08", submitted: null, decision: null, event: null, details: "", next_action: "Call", links: ["mailto:x@example.com"],
    source_chat: "", unconfirmed: 0,
  };
  const id = await saveItem(db, "me", null, input);
  const added = (await getItem(db, id)).item;
  assert.equal(added.source, "manual");
  assert.match(added.ext_id, /^manual-/);
  assert.equal(added.links, '["mailto:x@example.com"]');
  await saveItem(db, "me", id, { ...input, title: "Call the registrar today" });
  assert.equal((await getItem(db, id)).item.title, "Call the registrar today");

  const linked = (await listItems(db, f("q=letters")))[0];
  raw.exec(`INSERT INTO hq_links (from_item, to_item) VALUES (${id}, ${linked.id})`);
  await deleteItem(db, "me", id);
  assert.equal(await getItem(db, id), null);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hq_links WHERE from_item = ? OR to_item = ?").get(id, id).n, 0);
  assert.deepEqual(
    raw.prepare("SELECT summary FROM changes WHERE area = 'hq' ORDER BY id").all().map((r) => r.summary),
    ['Added "Call the registrar"', 'Edited "Call the registrar today"', 'Deleted "Call the registrar today"'],
  );
});

test("the import page: an export goes in as one batch, logged, and edited items are kept", async () => {
  const { raw, db } = seeded();
  const before = raw.prepare("SELECT COUNT(*) AS n FROM changes").get().n;
  // One item with a line break in its details: the statements must not be split on lines.
  const exp = parseExport(JSON.stringify({ source: "career", items: [
    item("chat", { type: "contact", status: "interview", details: "line one\nline two" }),
    item("new-contact", { type: "contact", status: "idea" }),
  ] }));
  const first = await importExport(db, "me@example.com", exp, { overwrite: false, now: "2026-12-04 09:00:00" });
  assert.deepEqual(first, { source: "career", items: 2, written: 2, kept: 0, total: 4 });
  assert.equal(raw.prepare("SELECT details FROM hq_items WHERE ext_id = 'chat'").get().details, "line one\nline two");
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM changes").get().n, before + 1);

  raw.exec("UPDATE hq_items SET edited_at = '2026-12-04 10:00:00' WHERE ext_id = 'new-contact'");
  const second = await importExport(db, "me@example.com", exp, { overwrite: false, now: "2026-12-04 11:00:00" });
  assert.deepEqual(second, { source: "career", items: 2, written: 1, kept: 1, total: 4 });
  const forced = await importExport(db, "me@example.com", exp, { overwrite: true, now: "2026-12-04 12:00:00" });
  assert.equal(forced.written, 2);
});
