// HQ's database code, run unchanged against the real migrations in Node's built-in SQLite
// through a small adapter with D1's interface (prepare / bind / all / first / run / batch).
import assert from "node:assert/strict";
import { test } from "node:test";

import { boardItems, dashboard, dateEntries, deleteItem, getItem, listItems, saveItem, setStatus } from "../src/lib/hq-db.ts";
import { SOURCES, STATUSES, TYPES, filtersFrom, importSql, parseExport } from "../src/lib/hq.ts";
import { freshDb } from "./d1-shim.mjs";

const TODAY = "2026-12-03";
const item = (id, over = {}) => ({
  id, type: "application", title: id, organization: "", status: "in_progress", priority: "medium",
  dates: { deadline: "", submitted: "", decision: "", event: "" }, links: [], details: "", next_action: "",
  related_ids: [], source_chat: "", ...over,
});

function seeded() {
  const { raw, db } = freshDb();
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
  return { raw, db };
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
    ['Added "Call the registrar"', 'Edited "Call the registrar today": title', 'Deleted "Call the registrar today"'],
  );
});

test("an edit's line says what changed: status and dates by value, the rest by name", async () => {
  const { raw, db } = seeded();
  const base = {
    type: "application", title: "Analyst", organization: "", status: "idea", priority: "high", deadline: "2026-12-08", submitted: null, decision: null,
    event: null, details: "", next_action: "", links: [], source_chat: "", unconfirmed: 0,
  };
  const id = await saveItem(db, "me", null, base);
  const last = () => raw.prepare("SELECT summary FROM hq_history ORDER BY id DESC LIMIT 1").get().summary;
  const next = { ...base, status: "in_progress", deadline: null, event: "2027-01-05", details: "private words", area: "projects" };
  await saveItem(db, "me", id, next);
  assert.equal(last(), 'Edited "Analyst": status In progress, no deadline, event 2027-01-05, details, area projects');
  await saveItem(db, "me", id, { ...next, area: undefined, links: ["https://example.com"], unconfirmed: 1 });
  assert.equal(last(), 'Edited "Analyst": links, marked unconfirmed');
});

test("every filter at once, with a long search, stays within D1's limits", async () => {
  const { db } = seeded();
  const all = {
    sources: [...SOURCES], types: [...TYPES], statuses: [...STATUSES], areas: Array.from({ length: 20 }, (_, i) => (i ? `area-${i}` : "career")),
    q: "a search that is a good deal longer than the fifty bytes allowed", unconfirmed: false,
  };
  assert.deepEqual(await dateEntries(db, all, "2026-01-01", "2027-12-31"), []);
  assert.deepEqual(await listItems(db, all), []);
  assert.ok((await dateEntries(db, { ...all, q: "" }, "2026-01-01", "2027-12-31")).length > 0);
});
