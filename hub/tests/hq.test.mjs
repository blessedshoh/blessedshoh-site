// HQ: parsing exports, checking records, the import's upsert rules, dates and filters.
// The SQL runs for real against the migration in Node's built-in SQLite.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  countdown,
  daysBetween,
  filterQuery,
  filterWhere,
  filtersFrom,
  importSql,
  itemFromForm,
  monthGrid,
  normalizeItem,
  parseExport,
  parseMonth,
  shiftMonth,
  sqlString,
  todayIn,
} from "../src/lib/hq.ts";

const MIGRATION = readFileSync(new URL("../migrations/0003_hq.sql", import.meta.url), "utf8");

function freshDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(MIGRATION);
  return db;
}

const item = (over = {}) => ({
  id: "example-msc",
  type: "application",
  title: "Example University MSc Finance",
  organization: "Example University",
  status: "in_progress",
  priority: "high",
  dates: { deadline: "2027-01-15", submitted: "", decision: "", event: "" },
  links: ["https://apply.example.edu/msc"],
  details: "Deadline 23:59 CET.",
  next_action: "Ask 2 referees",
  related_ids: ["example-letters"],
  source_chat: "planning chat",
  ...over,
});

const exportDoc = (source, items) => JSON.stringify({ source, generated_at: "2026-12-03", items });

// --- parsing ------------------------------------------------------------------------

test("a Markdown export's JSON block is found, even after another code block", () => {
  const md = [
    "# Export",
    "```text\nnot this\n```",
    "```json\n{\"note\": \"a different block\"}\n```",
    "## C. JSON data",
    "```json",
    exportDoc("masters", [item(), item({ id: "example-letters", type: "deadline", title: "Letters due", related_ids: [] })]),
    "```",
  ].join("\n");
  const parsed = parseExport(md);
  assert.equal(parsed.source, "masters");
  assert.deepEqual(
    parsed.items.map((i) => i.ext_id),
    ["example-msc", "example-letters"],
  );
});

test("a plain JSON export parses too", () => {
  assert.equal(parseExport(exportDoc("career", [item()])).items.length, 1);
});

test("a record is tidied: empty dates become null, UNCONFIRMED sets the flag, a self-link is dropped", () => {
  const it = normalizeItem(item({ details: "UNCONFIRMED: date from an aggregator", related_ids: ["example-msc", "x-1"], priority: "" }));
  assert.equal(it.deadline, "2027-01-15");
  assert.equal(it.submitted, null);
  assert.equal(it.unconfirmed, 1);
  assert.equal(it.priority, "medium");
  assert.deepEqual(it.related_ids, ["x-1"]);
});

test("errors name the record and the field", () => {
  assert.throws(() => normalizeItem(item({ status: "pending" })), /item example-msc: status "pending" is not one of/);
  assert.throws(() => normalizeItem(item({ type: "event" })), /item example-msc: type "event"/);
  assert.throws(() => normalizeItem(item({ dates: { deadline: "15 Jan 2027" } })), /deadline must be a date as YYYY-MM-DD/);
  assert.throws(() => normalizeItem(item({ dates: { deadline: "2027-02-30" } })), /2027-02-30 is not a real calendar day/);
  assert.throws(() => normalizeItem(item({ id: "Has Spaces" })), /lowercase letters, digits and hyphens/);
  assert.throws(() => normalizeItem(item({ title: "  " })), /title is empty/);
});

test("only web and mail links are accepted", () => {
  assert.deepEqual(normalizeItem(item({ links: ["mailto:admissions@example.edu"] })).links, ["mailto:admissions@example.edu"]);
  assert.throws(() => normalizeItem(item({ links: ["javascript:alert(1)"] })), /must start with https:\/\//);
});

test("every problem in an export is reported at once, including duplicate ids", () => {
  const doc = exportDoc("career", [item(), item(), item({ id: "b", status: "nope" })]);
  assert.throws(() => parseExport(doc), (error) => {
    assert.match(error.message, /2 problem\(s\) in the career export/);
    assert.match(error.message, /item b: status "nope"/);
    assert.match(error.message, /item example-msc appears more than once/);
    return true;
  });
});

test("the export's source must be masters or career", () => {
  assert.throws(() => parseExport(exportDoc("manual", [])), /source must be "masters" or "career"/);
});

// --- the import, run for real ---------------------------------------------------------

const rows = (db, sql = "SELECT source, ext_id, status, deadline, title FROM hq_items ORDER BY source, ext_id") => db.prepare(sql).all();

test("an import inserts every item and resolves related ids to links", () => {
  const db = freshDb();
  const exp = parseExport(exportDoc("masters", [item(), item({ id: "example-letters", type: "deadline", title: "Letters due", related_ids: ["example-msc"] })]));
  db.exec(importSql(exp, { overwrite: false, now: "2026-12-03 10:00:00" }));
  assert.equal(rows(db).length, 2);
  const links = rows(db, "SELECT f.ext_id AS f, t.ext_id AS t FROM hq_links JOIN hq_items f ON f.id = from_item JOIN hq_items t ON t.id = to_item ORDER BY f");
  assert.deepEqual(links.map((l) => `${l.f}->${l.t}`), ["example-letters->example-msc", "example-msc->example-letters"]);
});

test("re-importing updates by (source, id) without duplicating", () => {
  const db = freshDb();
  db.exec(importSql(parseExport(exportDoc("masters", [item()])), { overwrite: false, now: "2026-12-03 10:00:00" }));
  db.exec(importSql(parseExport(exportDoc("masters", [item({ status: "submitted" })])), { overwrite: false, now: "2026-12-04 10:00:00" }));
  assert.deepEqual(rows(db).map((r) => r.status), ["submitted"]);
});

test("an item edited in the dashboard survives an older export, unless overwrite is set", () => {
  const db = freshDb();
  db.exec(importSql(parseExport(exportDoc("masters", [item()])), { overwrite: false, now: "2026-12-03 10:00:00" }));
  db.exec("UPDATE hq_items SET status = 'submitted', edited_at = '2026-12-03 12:00:00'");
  db.exec(importSql(parseExport(exportDoc("masters", [item({ status: "idea" })])), { overwrite: false, now: "2026-12-04 10:00:00" }));
  assert.equal(rows(db)[0].status, "submitted");
  db.exec(importSql(parseExport(exportDoc("masters", [item({ status: "idea" })])), { overwrite: true, now: "2026-12-05 10:00:00" }));
  assert.equal(rows(db)[0].status, "idea");
});

test("the same id in two exports is two items, and links prefer their own source", () => {
  const db = freshDb();
  const cfa = (over) => item({ id: "exam-shared", type: "exam", title: "Shared exam", status: "done", related_ids: [], ...over });
  db.exec(importSql(parseExport(exportDoc("masters", [cfa({ next_action: "Report to schools" })])), { overwrite: false, now: "2026-12-03 10:00:00" }));
  db.exec(
    importSql(parseExport(exportDoc("career", [cfa({ next_action: "Add to resumes" }), item({ id: "resume", type: "document", title: "Resume", related_ids: ["exam-shared"] })])), {
      overwrite: false,
      now: "2026-12-03 10:00:00",
    }),
  );
  assert.deepEqual(rows(db, "SELECT source FROM hq_items WHERE ext_id = 'exam-shared' ORDER BY source").map((r) => r.source), ["career", "masters"]);
  const target = rows(db, "SELECT t.source FROM hq_links JOIN hq_items f ON f.id = from_item JOIN hq_items t ON t.id = to_item WHERE f.ext_id = 'resume'");
  assert.deepEqual(target.map((r) => r.source), ["career"]);
});

test("text with quotes and SQL in it is stored as text", () => {
  const db = freshDb();
  const nasty = "O'Brien'); DROP TABLE hq_items; --";
  db.exec(importSql(parseExport(exportDoc("career", [item({ title: nasty, details: "it's \"quoted\"" })])), { overwrite: false, now: "2026-12-03 10:00:00" }));
  assert.equal(rows(db)[0].title, nasty);
  assert.equal(sqlString(null), "NULL");
  assert.equal(sqlString("a'b"), "'a''b'");
});

test("the database refuses values outside the lists, even if code let them through", () => {
  const db = freshDb();
  assert.throws(() => db.exec("INSERT INTO hq_items (source, ext_id, type, title, status) VALUES ('masters', 'x', 'application', 'X', 'pending')"), /CHECK constraint/);
  assert.throws(() => db.exec("INSERT INTO hq_items (source, ext_id, type, title, status, deadline) VALUES ('masters', 'x', 'application', 'X', 'idea', '15/01/2027')"), /CHECK constraint/);
});

test("deleting an item deletes its links", () => {
  const db = freshDb();
  db.exec(importSql(parseExport(exportDoc("masters", [item(), item({ id: "example-letters", type: "deadline", title: "L", related_ids: ["example-msc"] })])), { overwrite: false, now: "n" }));
  db.exec("DELETE FROM hq_items WHERE ext_id = 'example-msc'");
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM hq_links")[0].n, 0);
});

// --- dates ---------------------------------------------------------------------------

test("today is counted in Shanghai: 20:00 UTC is already the next day there", () => {
  assert.equal(todayIn("Asia/Shanghai", new Date("2026-12-03T20:00:00Z")), "2026-12-04");
  assert.equal(todayIn("Asia/Shanghai", new Date("2026-12-03T15:59:00Z")), "2026-12-03");
});

test("countdowns read naturally, across a month end", () => {
  assert.equal(countdown("2026-12-03", "2026-12-03"), "today");
  assert.equal(countdown("2026-12-03", "2026-12-04"), "tomorrow");
  assert.equal(countdown("2026-12-31", "2027-01-15"), "in 15 days");
  assert.equal(countdown("2026-12-03", "2026-12-01"), "2 days ago");
  assert.equal(daysBetween("2027-02-28", "2027-03-01"), 1);
});

test("a month grid starts on Monday and covers the whole month in full weeks", () => {
  const dec = monthGrid("2026-12"); // 1 Dec 2026 is a Tuesday
  assert.equal(dec[0][0], "2026-11-30");
  assert.ok(dec.every((w) => w.length === 7));
  assert.ok(dec.flat().includes("2026-12-31"));
  assert.equal(dec.at(-1).at(-1), "2027-01-03");
  const feb = monthGrid("2027-02"); // 1 Feb 2027 is a Monday, 28 Feb a Sunday
  assert.equal(feb.length, 4);
  assert.equal(feb[0][0], "2027-02-01");
});

test("months parse strictly and shift across years", () => {
  assert.equal(parseMonth("2027-13", "2026-12"), "2026-12");
  assert.equal(parseMonth("2027-01", "2026-12"), "2027-01");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2027-01", -1), "2026-12");
});

// --- filters ---------------------------------------------------------------------------

test("filters keep only known values and round-trip through a link", () => {
  const f = filtersFrom(new URLSearchParams("source=career&source=bogus&type=contact&type=contact&q=%20Alpha%20&unconfirmed=1"));
  assert.deepEqual(f, { sources: ["career"], types: ["contact"], statuses: [], q: "Alpha", unconfirmed: true });
  assert.deepEqual(filtersFrom(new URLSearchParams(filterQuery(f).slice(1))), f);
  assert.equal(filterQuery(filtersFrom(new URLSearchParams(""))), "");
});

test("the filter clause selects the right rows, and a search treats % and _ literally", () => {
  const db = freshDb();
  db.exec(
    importSql(parseExport(exportDoc("career", [item({ id: "a", title: "Alpha 100% waiver", type: "scholarship" }), item({ id: "b", title: "Beta Bank", type: "application", related_ids: [] })])), {
      overwrite: false,
      now: "n",
    }),
  );
  db.exec(importSql(parseExport(exportDoc("masters", [item({ id: "c", title: "Alpha MSc", related_ids: [] })])), { overwrite: false, now: "n" }));
  const run = (qs) => {
    const { sql, binds } = filterWhere(filtersFrom(new URLSearchParams(qs)));
    return db.prepare(`SELECT ext_id FROM hq_items WHERE ${sql} ORDER BY ext_id`).all(...binds).map((r) => r.ext_id);
  };
  assert.deepEqual(run(""), ["a", "b", "c"]);
  assert.deepEqual(run("source=career"), ["a", "b"]);
  assert.deepEqual(run("type=application"), ["b", "c"]);
  assert.deepEqual(run("q=Alpha"), ["a", "c"]);
  assert.deepEqual(run("q=100%25"), ["a"]);
  assert.deepEqual(run("q=_"), []);
  assert.deepEqual(run("source=career&type=application"), ["b"]);
});

// --- the edit form -----------------------------------------------------------------------

test("the edit form reads every field and refuses bad ones", () => {
  const form = new FormData();
  for (const [k, v] of Object.entries({
    title: " Email admissions ", type: "task", status: "idea", priority: "high", deadline: "2027-01-07",
    links: "https://portal.example.edu\n\nmailto:admissions@example.edu", details: "x",
  })) form.set(k, v);
  const it = itemFromForm(form);
  assert.equal(it.title, "Email admissions");
  assert.equal(it.submitted, null);
  assert.deepEqual(it.links, ["https://portal.example.edu", "mailto:admissions@example.edu"]);
  form.set("status", "pending");
  assert.throws(() => itemFromForm(form), /Pick a status/);
  form.set("status", "idea");
  form.set("deadline", "2027-02-31");
  assert.throws(() => itemFromForm(form), /not a real calendar day/);
});
