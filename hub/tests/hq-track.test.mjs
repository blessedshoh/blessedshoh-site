// HQ phase 2's tracking data: the document checklist, referee letters, networking and
// firm limits, run against every migration in Node's built-in SQLite.
import assert from "node:assert/strict";
import { test } from "node:test";

import { filtersFrom, importSql, parseExport } from "../src/lib/hq.ts";
import {
  addReferee,
  contactList,
  contactState,
  firmFor,
  firms,
  firmSuggestions,
  logTouch,
  markReferee,
  matrix,
  referees,
  saveCell,
  saveFirm,
  saveLetter,
  setStage,
  stageCounts,
  touches,
} from "../src/lib/hq-track.ts";
import { freshDb } from "./d1-shim.mjs";

const item = (id, over = {}) => ({ id, type: "application", title: id, status: "in_progress", ...over });
const masters = [
  item("program-example-msc", { type: "program", dates: { deadline: "2027-01-15" }, related_ids: ["doc-example-cv", "doc-example-sop"] }),
  item("program-closed", { type: "program", status: "dropped", related_ids: ["doc-example-cv"] }),
  item("doc-example-cv", { type: "document", title: "CV", status: "done" }),
  item("doc-example-sop", { type: "document", title: "Statement of purpose", status: "idea" }),
  item("contact-prof-example", { type: "contact", title: "Prof. Example", status: "idea" }),
];
const career = [
  item("app-example-bank-1", { organization: "Example Bank", status: "submitted" }),
  item("app-example-bank-2", { organization: "example bank ", status: "rejected" }),
  item("app-example-bank-3", { organization: "Example Bank", status: "idea" }),
  item("app-other-firm", { organization: "Other Firm", status: "submitted" }),
  item("contact-jane-doe", { type: "contact", title: "Jane Doe", status: "submitted", dates: { deadline: "2026-12-09" } }),
];
const load = (raw, source, items, overwrite = false) =>
  raw.exec(importSql(parseExport(JSON.stringify({ source, items })), { overwrite, now: "2026-12-03 01:00:00" }));

function seeded() {
  const { raw, db } = freshDb();
  load(raw, "masters", masters);
  load(raw, "career", career);
  const id = (ext) => raw.prepare("SELECT id FROM hq_items WHERE ext_id = ?").get(ext).id;
  const changes = () => raw.prepare("SELECT COUNT(*) AS n FROM changes WHERE area = 'hq'").get().n;
  return { raw, db, id, changes };
}
const all = filtersFrom(new URLSearchParams());

// --- checklist ----------------------------------------------------------------------

test("the checklist's columns are open programs with linked documents; linked cells start as required", async () => {
  const { db, id } = seeded();
  const m = await matrix(db, all);
  assert.deepEqual(m.apps.map((a) => a.title), ["program-example-msc"]);
  assert.deepEqual(m.docs.map((d) => d.title).sort(), ["CV", "Statement of purpose"]);
  const cv = m.cells[`${id("doc-example-cv")}:${id("program-example-msc")}`];
  const sop = m.cells[`${id("doc-example-sop")}:${id("program-example-msc")}`];
  assert.deepEqual(cv, { requirement: "required", status: "ready", note: "", saved: false, file: null });
  assert.deepEqual(sop, { requirement: "required", status: "missing", note: "", saved: false, file: null });
  assert.equal(m.apps[0].required, 2);
  assert.equal(m.apps[0].missing, 1);
});

test("saving a cell stores it, and a ready document no longer counts as missing", async () => {
  const { db, id, changes } = seeded();
  const before = changes();
  await saveCell(db, "owner", id("doc-example-sop"), id("program-example-msc"), { requirement: "required", status: "ready", note: "max 2 pages" });
  const m = await matrix(db, all);
  assert.deepEqual(m.cells[`${id("doc-example-sop")}:${id("program-example-msc")}`], { requirement: "required", status: "ready", note: "max 2 pages", saved: true, file: null });
  assert.equal(m.apps[0].missing, 0);
  assert.equal(changes(), before + 1);
});

test("a cell can only join a document to something you apply to", async () => {
  const { db, id } = seeded();
  await assert.rejects(saveCell(db, "owner", id("program-example-msc"), id("doc-example-cv"), { requirement: "required", status: "ready", note: "" }), /document/);
});

// --- letters ------------------------------------------------------------------------

test("a referee's letter is due on the program's deadline unless given its own date", async () => {
  const { db, id } = seeded();
  const refId = await addReferee(db, "owner", { title: "Dr. New Referee", organization: "Example University", email: "ref@example.edu" });
  await saveLetter(db, "owner", refId, id("program-example-msc"), { status: "requested", requested_on: "2026-12-04" });
  await markReferee(db, "owner", id("contact-prof-example"), true);
  await saveLetter(db, "owner", id("contact-prof-example"), id("program-example-msc"), { status: "agreed", due: "2027-01-10" });

  const list = await referees(db);
  assert.deepEqual(list.map((r) => r.title).sort(), ["Dr. New Referee", "Prof. Example"]);
  const fresh = list.find((r) => r.title === "Dr. New Referee");
  assert.equal(fresh.email, "ref@example.edu");
  assert.deepEqual(
    fresh.letters.map((l) => [l.status, l.requested_on, l.due, l.due_effective]),
    [["requested", "2026-12-04", null, "2027-01-15"]],
  );
  assert.equal(list.find((r) => r.title === "Prof. Example").letters[0].due_effective, "2027-01-10");

  // A second save changes only what it names.
  await saveLetter(db, "owner", refId, id("program-example-msc"), { status: "submitted", submitted_on: "2026-12-20" });
  const again = (await referees(db)).find((r) => r.title === "Dr. New Referee").letters[0];
  assert.deepEqual([again.status, again.requested_on, again.submitted_on], ["submitted", "2026-12-04", "2026-12-20"]);
});

test("a referee must be a contact", async () => {
  const { db, id } = seeded();
  await assert.rejects(saveLetter(db, "owner", id("doc-example-cv"), id("program-example-msc"), { status: "requested" }), /contact/);
});

// --- networking -----------------------------------------------------------------------

test("an imported contact waiting for a reply starts as sent, with its follow-up date", async () => {
  const { db, id } = seeded();
  const jane = await contactState(db, id("contact-jane-doe"));
  assert.deepEqual([jane.stage, jane.follow_up, jane.follow_ups_sent], ["sent", "2026-12-09", 0]);
  const counts = Object.fromEntries((await stageCounts(db)).map((r) => [r.stage, r.n]));
  assert.deepEqual(counts, { to_contact: 1, sent: 1 });
});

test("logging a reply moves the contact to replied, and the log lists newest first", async () => {
  const { db, id, changes } = seeded();
  const jane = id("contact-jane-doe");
  const before = changes();
  await logTouch(db, "owner", jane, { day: "2026-12-04", channel: "email", direction: "out", summary: "Second note" });
  await logTouch(db, "owner", jane, { day: "2026-12-06", channel: "email", direction: "in", summary: "She replied" });
  const s = await contactState(db, jane);
  assert.deepEqual([s.stage, s.follow_up, s.follow_ups_sent], ["replied", null, 1]);
  assert.deepEqual((await touches(db, jane)).map((t) => t.summary), ["She replied", "Second note"]);
  assert.equal((await contactList(db, {})).find((c) => c.id === jane).last_touch, "2026-12-06");
  assert.equal(changes(), before + 2);
});

test("marking no reply clears the follow-up; a contact added by hand gets networking state on first use", async () => {
  const { raw, db, id } = seeded();
  await setStage(db, "owner", id("contact-jane-doe"), "no_reply");
  assert.equal((await contactState(db, id("contact-jane-doe"))).follow_up, null);

  raw.exec("INSERT INTO hq_items (source, ext_id, type, title, status) VALUES ('manual', 'manual-x', 'contact', 'Added Here', 'idea')");
  const added = id("manual-x");
  assert.equal((await contactList(db, {})).find((c) => c.id === added).stage, "to_contact");
  await logTouch(db, "owner", added, { day: "2026-12-04", channel: "linkedin", direction: "out", summary: "" });
  assert.deepEqual([(await contactState(db, added)).stage, (await contactState(db, added)).follow_up], ["sent", "2026-12-11"]);
});

test("only contacts have a networking log", async () => {
  const { db, id } = seeded();
  await assert.rejects(logTouch(db, "owner", id("doc-example-cv"), { day: "2026-12-04", channel: "email", direction: "out", summary: "" }), /contact/);
});

// --- firms ----------------------------------------------------------------------------

test("a firm's used slots count its applications whatever the name's case or spacing", async () => {
  const { db } = seeded();
  await saveFirm(db, "owner", { name: " Example Bank ", app_limit: 3, used_outside: 0, sponsorship: "unknown", notes: "" });
  let firm = (await firms(db))[0];
  assert.deepEqual([firm.name, firm.used, firm.left, firm.flag, firm.open], ["Example Bank", 2, 1, "last", 1]);
  await saveFirm(db, "owner", { name: "example bank", app_limit: 3, used_outside: 1, sponsorship: "yes", notes: "One from last year" });
  firm = (await firms(db))[0];
  assert.equal((await firms(db)).length, 1);
  assert.deepEqual([firm.used, firm.left, firm.flag, firm.sponsorship], [3, 0, "full", "yes"]);
  assert.equal((await firmFor(db, "EXAMPLE BANK")).flag, "full");
  assert.equal(await firmFor(db, "Nowhere Ltd"), null);
});

test("firms with applications but no limits are suggested", async () => {
  const { db } = seeded();
  await saveFirm(db, "owner", { name: "Example Bank", app_limit: null, used_outside: 0, sponsorship: "unknown", notes: "" });
  assert.deepEqual(await firmSuggestions(db), ["Other Firm"]);
});

// --- imports leave HQ's own data alone ------------------------------------------------

test("a full re-import keeps checklist cells, letters, networking, touches and firms", async () => {
  const { raw, db, id } = seeded();
  await saveCell(db, "owner", id("doc-example-sop"), id("program-example-msc"), { requirement: "optional", status: "drafting", note: "" });
  await markReferee(db, "owner", id("contact-prof-example"), true);
  await saveLetter(db, "owner", id("contact-prof-example"), id("program-example-msc"), { status: "agreed" });
  await logTouch(db, "owner", id("contact-jane-doe"), { day: "2026-12-06", channel: "email", direction: "in", summary: "Replied" });
  await saveFirm(db, "owner", { name: "Example Bank", app_limit: 3, used_outside: 0, sponsorship: "unknown", notes: "" });

  load(raw, "masters", masters, true);
  load(raw, "career", career, true);
  const count = (table) => raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  assert.equal(count("hq_requirements"), 1);
  assert.equal(count("hq_letters"), 1);
  assert.equal(count("hq_touches"), 1);
  assert.equal(count("hq_firms"), 1);
  assert.equal((await contactState(db, id("contact-jane-doe"))).stage, "replied");
  assert.equal((await contactState(db, id("contact-prof-example"))).is_referee, 1);
});

import { trackingCounts } from "../src/lib/hq-track.ts";

test("the dashboard counts follow-ups due, letters outstanding and documents missing", async () => {
  const { db, id } = seeded();
  await saveLetter(db, "owner", id("contact-prof-example"), id("program-example-msc"), { status: "requested" });
  assert.deepEqual(await trackingCounts(db, all, "2026-12-09"), { followUps: 1, letters: 1, missingDocs: 1, docPrograms: 1 });
  assert.equal((await trackingCounts(db, all, "2026-12-08")).followUps, 0);
});
