// HQ's areas: which area an item is in, each area's status and journal, and what the front page says.
import assert from "node:assert/strict";
import { test } from "node:test";

import { addArea, addJournal, areaCards, deleteJournal, listAreas, listJournal, nextDates, setArea } from "../src/lib/hq-areas.ts";
import { getItem, listItems, saveItem } from "../src/lib/hq-db.ts";
import { logTouch } from "../src/lib/hq-track.ts";
import { applyImport, applyUpdate, parseUpdate } from "../src/lib/hq-update.ts";
import { ago, filterQuery, filtersFrom, importSql, parseExport, shanghaiDay } from "../src/lib/hq.ts";
import { Invalid } from "../src/lib/validate.ts";
import { dumpHq, freshDb } from "./d1-shim.mjs";

const OWNER = "owner@example.com";
const CHAT = "claude-connector";
const item = (id, over = {}) => ({ id, type: "application", title: `Title ${id}`, status: "in_progress", ...over });
const fields = (over = {}) => ({
  type: "task", title: "Example task", organization: "", status: "idea", priority: "medium", deadline: null, submitted: null, decision: null,
  event: null, details: "", next_action: "", links: [], source_chat: "", unconfirmed: 0, ...over,
});

function setup(items = []) {
  const { raw, db } = freshDb();
  if (items.length > 0) raw.exec(importSql(parseExport(JSON.stringify({ source: "career", items })), { overwrite: false, now: "2026-12-01 01:00:00" }));
  const id = (ext) => raw.prepare("SELECT id FROM hq_items WHERE ext_id = ?").get(ext).id;
  const all = (sql, ...args) => raw.prepare(sql).all(...args).map((r) => ({ ...r }));
  return { raw, db, id, all };
}
const update = (over) => parseUpdate(JSON.stringify({ hq_update: 1, source: "career", ...over }));
const jane = item("jane", { type: "contact", title: "Jane Example", status: "idea" });
const touch = { day: "2026-12-04", channel: "chat", direction: "out", summary: "" };

// --- the area of an item ------------------------------------------------------------------------

test("an item keeps its area unless one is given; an unknown area is refused", async () => {
  const { db } = setup();
  const areaOf = async (id) => (await getItem(db, id)).item.area;
  const plain = await saveItem(db, OWNER, null, fields());
  assert.equal(await areaOf(plain), "career");
  const id = await saveItem(db, OWNER, null, fields({ area: "health" }));
  await saveItem(db, OWNER, id, fields({ title: "Renamed" }));
  assert.equal(await areaOf(id), "health");
  await saveItem(db, OWNER, id, fields({ area: "projects" }));
  assert.equal(await areaOf(id), "projects");
  await assert.rejects(saveItem(db, OWNER, id, fields({ area: "nowhere" })), /no area "nowhere"/);
  await assert.rejects(saveItem(db, OWNER, null, fields({ area: "nowhere" })), /no area "nowhere"/);
});

test("an item in an archived area can still be edited, but nothing new goes there", async () => {
  const { raw, db } = setup();
  const id = await saveItem(db, OWNER, null, fields({ area: "health" }));
  raw.exec("UPDATE hq_areas SET archived = 1 WHERE id = 'health'");
  await saveItem(db, OWNER, id, fields({ title: "Still fine", area: "health" }));
  await assert.rejects(saveItem(db, OWNER, null, fields({ area: "health" })), /archived/);
});

test("items filter by area, and links keep the filter", async () => {
  const { db } = setup();
  await saveItem(db, OWNER, null, fields({ title: "Run", area: "health" }));
  await saveItem(db, OWNER, null, fields({ title: "Apply" }));
  const f = filtersFrom(new URLSearchParams("area=health&area=%27drop"));
  assert.deepEqual(f.areas, ["health"]);
  assert.deepEqual((await listItems(db, f)).map((i) => i.title), ["Run"]);
  assert.equal(filterQuery(f), "?area=health");
});

test("a chat logged with a contact outside career sets no follow-up", async () => {
  const { db, id } = setup([jane, { ...jane, id: "sam", title: "Sam Example" }]);
  await saveItem(db, OWNER, id("sam"), fields({ type: "contact", title: "Sam Example", area: "people" }));
  assert.deepEqual(await logTouch(db, CHAT, id("jane"), touch), { stage: "sent", follow_up: "2026-12-11", follow_ups_sent: 0 });
  for (const day of ["2026-12-04", "2026-12-20"]) {
    assert.deepEqual(await logTouch(db, CHAT, id("sam"), { ...touch, day }), { stage: "sent", follow_up: null, follow_ups_sent: 0 });
  }
});

test("moving a contact out of career clears its follow-up", async () => {
  const { db, id, all } = setup([jane]);
  await logTouch(db, OWNER, id("jane"), touch);
  await saveItem(db, OWNER, id("jane"), fields({ type: "contact", title: "Jane Example", area: "people" }));
  assert.deepEqual(all("SELECT stage, follow_up FROM hq_contacts"), [{ stage: "sent", follow_up: null }]);
});

test("an import leaves areas, pages, journal and history alone", async () => {
  const { raw, db, id, all } = setup([item("app")]);
  await saveItem(db, OWNER, id("app"), fields({ type: "application", area: "projects" }));
  raw.exec(`UPDATE hq_pages SET body = 'Mine' WHERE slug = 'me';
    INSERT INTO hq_journal (day, area, text, item_id) VALUES ('2026-12-01', 'health', 'Ran 5 km', ${id("app")});`);
  const kept = () => {
    const { hq_areas, hq_pages, hq_journal } = dumpHq(raw);
    return { hq_areas, hq_pages, hq_journal, rows: all("SELECT * FROM hq_history_rows"), area: all("SELECT area FROM hq_items WHERE ext_id = 'app'") };
  };
  const before = kept();
  const history = all("SELECT * FROM hq_history");
  await applyImport(db, OWNER, parseExport(JSON.stringify({ source: "career", items: [item("app", { title: "From the export" })] })), true);
  assert.equal(all("SELECT title FROM hq_items")[0].title, "From the export");
  assert.deepEqual(kept(), before);
  assert.deepEqual(all("SELECT * FROM hq_history").slice(0, -1), history);
});

test("an update block can place a new item in an area, but not move an existing one", async () => {
  const { db, all } = setup([item("app")]);
  const sam = { id: "sam", type: "contact", title: "Sam Example", status: "submitted", deadline: "2026-12-09", area: "people" };
  await applyUpdate(db, CHAT, update({ items: [sam], touches: [{ contact: "sam", day: "2026-12-04", direction: "out" }] }));
  assert.deepEqual(all("SELECT i.area, c.stage, c.follow_up FROM hq_items i JOIN hq_contacts c ON c.item_id = i.id"), [{ area: "people", stage: "sent", follow_up: null }]);
  await assert.rejects(applyUpdate(db, CHAT, update({ items: [{ id: "app", area: "health" }] })), /item app: its area can only be changed in HQ or with hq_update_item/);
  await assert.rejects(applyUpdate(db, CHAT, update({ items: [item("new", { area: "nowhere" })] })), /item new: there is no area "nowhere"/);
  assert.throws(() => update({ items: [item("new", { area: "No Good" })] }), /item new: area/);
});

// --- areas and the journal ------------------------------------------------------------------------

const area = async (db, id) => (await listAreas(db, true)).find((a) => a.id === id);
const lastSummary = (s) => s.all("SELECT summary FROM hq_history ORDER BY id DESC LIMIT 1")[0].summary;

test("a status gets a new date; a goal alone doesn't", async () => {
  const s = setup();
  await setArea(s.db, CHAT, "health", { goal: "Sleep eight hours" });
  assert.deepEqual([(await area(s.db, "health")).goal, (await area(s.db, "health")).status_at], ["Sleep eight hours", null]);
  await setArea(s.db, CHAT, "health", { status_line: "Sleeping better", mood: "good" });
  const h = await area(s.db, "health");
  assert.deepEqual([h.goal, h.status_line, h.mood], ["Sleep eight hours", "Sleeping better", "good"]);
  assert.match(h.status_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  await assert.rejects(setArea(s.db, CHAT, "health", { mood: "great" }), /mood/);
  await assert.rejects(setArea(s.db, CHAT, "nowhere", { goal: "x" }), /no area "nowhere"/);
  await assert.rejects(setArea(s.db, CHAT, "health", { status_line: "x".repeat(301) }), /300/);
  await assert.rejects(setArea(s.db, CHAT, "health", {}), /Nothing to change/);
});

test("a new area comes with a notes page; a reserved or taken name is refused", async () => {
  const s = setup();
  assert.equal(await addArea(s.db, OWNER, " Side Business "), "side-business");
  assert.deepEqual((await listAreas(s.db)).map((a) => a.id), ["career", "projects", "people", "health", "side-business"]);
  assert.deepEqual(s.all("SELECT title, area FROM hq_pages WHERE slug = 'side-business'"), [{ title: "Side Business notes", area: "side-business" }]);
  for (const name of ["Home", "Board", "Health", "Me", "New", "  ", "!!!"]) await assert.rejects(addArea(s.db, OWNER, name), Invalid, name);
});

test("an area can be renamed and archived, except that career stays", async () => {
  const s = setup();
  await setArea(s.db, OWNER, "health", { name: "Body" });
  assert.deepEqual(s.all("SELECT title FROM hq_pages WHERE slug = 'health'"), [{ title: "Body notes" }]);
  await setArea(s.db, OWNER, "health", { archived: true });
  assert.ok(!(await listAreas(s.db)).some((a) => a.id === "health"));
  await setArea(s.db, OWNER, "health", { archived: false });
  assert.ok((await listAreas(s.db)).some((a) => a.id === "health"));
  await assert.rejects(setArea(s.db, OWNER, "career", { archived: true }), /Career/);
});

test("the journal: newest day first, by area and by words", async () => {
  const s = setup([item("app")]);
  const add = (day, area, text, over = {}) => addJournal(s.db, CHAT, { day, area, text, milestone: false, ...over }, "2026-12-22");
  await add("2026-12-01", "health", "Ran 5 km");
  await add("2026-12-20", "health", "Ran 10 km", { milestone: true });
  await add("2026-12-10", "career", "Applied", { item_id: s.id("app") });
  assert.deepEqual((await listJournal(s.db, {})).map((j) => j.day), ["2026-12-20", "2026-12-10", "2026-12-01"]);
  assert.deepEqual((await listJournal(s.db, { area: "health", limit: 1 })).map((j) => [j.text, j.milestone]), [["Ran 10 km", 1]]);
  assert.deepEqual((await listJournal(s.db, { q: "5 km" })).map((j) => j.day), ["2026-12-01"]);
  await deleteJournal(s.db, OWNER, (await listJournal(s.db, { q: "5 km" }))[0].id);
  assert.equal((await listJournal(s.db, {})).length, 2);
});

test("a future day needs a milestone, and an entry needs text, a real area and a real item", async () => {
  const s = setup();
  const add = (over) => addJournal(s.db, CHAT, { day: "2026-12-22", area: "health", text: "x", milestone: false, ...over }, "2026-12-22");
  await add({});
  await add({ day: "2027-06-01", milestone: true });
  await assert.rejects(add({ day: "2026-12-23" }), /milestone/);
  await assert.rejects(add({ day: "2026-02-30" }), /not a real calendar day/);
  await assert.rejects(add({ text: "  " }), /text/);
  await assert.rejects(add({ text: "x".repeat(2001) }), /2,000/);
  await assert.rejects(add({ area: "nowhere" }), /no area "nowhere"/);
  await assert.rejects(add({ item_id: 99 }), /no item #99/);
});

test("journal summaries never contain the text", async () => {
  const s = setup();
  const p = { day: "2026-12-01", area: "health", text: "Private sentence" };
  await addJournal(s.db, CHAT, { ...p, milestone: false });
  assert.equal(lastSummary(s), "Added a journal entry to Health");
  const id = await addJournal(s.db, CHAT, { ...p, milestone: true });
  assert.equal(lastSummary(s), "Added a milestone to Health");
  await deleteJournal(s.db, OWNER, id);
  assert.equal(lastSummary(s), "Removed a milestone from Health");
});

// --- what the front page knows ------------------------------------------------------------------------

test("a UTC time falls on the Shanghai day", () => {
  assert.equal(shanghaiDay("2026-12-20 17:00:00"), "2026-12-21");
  assert.equal(shanghaiDay("2026-12-20 15:59:59"), "2026-12-20");
});

test("a status is old after 30 days, counted from the Shanghai day it was written", async () => {
  const s = setup();
  s.raw.exec("UPDATE hq_areas SET status_line = 'Fine', mood = 'good', status_at = '2026-11-20 17:00:00' WHERE id = 'health'");
  const health = async (today) => (await areaCards(s.db, today)).find((a) => a.id === "health");
  assert.deepEqual([(await health("2026-12-21")).ageDays, (await health("2026-12-21")).old], [30, false]);
  assert.deepEqual([(await health("2026-12-22")).ageDays, (await health("2026-12-22")).old], [31, true]);
});

test("facts count what is there and leave out zeros", async () => {
  const s = setup([
    item("a", { status: "submitted" }), item("b", { type: "program", status: "submitted" }), item("c", { status: "interview" }), item("d", { status: "test" }), item("e", { status: "offer" }),
    item("msc", { type: "program", title: "Example MSc", dates: { deadline: "2027-01-05" } }), item("later", { dates: { deadline: "2027-02-01" } }), item("past", { dates: { deadline: "2026-12-01" } }),
    jane, { ...jane, id: "sam", title: "Sam Example" }, item("book", { type: "skill", title: "Example course", dates: { deadline: "2026-12-30" } }),
  ]);
  s.raw.exec("UPDATE hq_items SET area = 'projects' WHERE type = 'skill'");
  await logTouch(s.db, OWNER, s.id("jane"), { ...touch, day: "2026-12-04" });
  await logTouch(s.db, OWNER, s.id("jane"), { ...touch, day: "2026-12-05" });
  await logTouch(s.db, OWNER, s.id("sam"), { ...touch, day: "2026-11-30" });
  const add = (day, area, milestone) => addJournal(s.db, OWNER, { day, area, text: "x", milestone }, "2026-12-22");
  await add("2026-12-06", "projects", true);
  await add("2026-11-14", "health", false);
  await add("2027-03-01", "health", true); // planned, so neither done this month nor the last entry
  const facts = Object.fromEntries((await areaCards(s.db, "2026-12-22")).map((a) => [a.id, a.facts]));
  assert.deepEqual(facts, {
    career: "2 waiting · 2 interviews · 1 offer · next: Example MSc, 5 Jan",
    projects: "1 milestone this month · next: Example course, 30 Dec · last entry 6 Dec",
    people: "2 contacts · 1 spoken to this month",
    health: "last entry 14 Nov",
  });
});

test("a new HQ has honest cards", async () => {
  const cards = await areaCards(setup().db, "2026-12-22");
  assert.equal(cards.length, 4);
  for (const c of cards) assert.deepEqual([c.facts, c.old, c.ageDays], ["nothing recorded yet", true, null]);
  assert.doesNotMatch(JSON.stringify(cards), /NaN|undefined/);
});

test("the next 30 days covers every area, and leaves out closed items and contacts' old dates", async () => {
  const s = setup([
    item("in", { title: "In", dates: { deadline: "2027-01-21" } }), item("out", { dates: { deadline: "2027-01-22" } }),
    item("sent", { status: "submitted", dates: { deadline: "2027-01-02" } }), { ...jane, dates: { deadline: "2027-01-02" } },
  ]);
  await saveItem(s.db, OWNER, null, fields({ title: "Dentist", event: "2026-12-28", area: "health" }));
  assert.deepEqual((await nextDates(s.db, "2026-12-22")).map((e) => [e.title, e.day]), [["Dentist", "2026-12-28"], ["In", "2027-01-21"]]);
});

test("ages read as a person would say them", () => {
  assert.deepEqual([0, 1, 13, 14, 30, 59, 60, 365].map(ago), ["today", "yesterday", "13 days ago", "2 weeks ago", "4 weeks ago", "8 weeks ago", "2 months ago", "12 months ago"]);
});

test("a mood alone never makes an old sentence look current", async () => {
  const s = setup();
  await setArea(s.db, CHAT, "health", { status_line: "Fine", mood: "good" });
  s.raw.exec("UPDATE hq_areas SET status_at = '2026-10-01 00:00:00' WHERE id = 'health'");
  await setArea(s.db, CHAT, "health", { mood: "waiting" });
  const h = (await areaCards(s.db, "2026-12-22")).find((a) => a.id === "health");
  assert.deepEqual([h.mood, h.status_at, h.old], ["waiting", "2026-10-01 00:00:00", true]);
});

test("a journal search takes a long sentence", async () => {
  const s = setup();
  const long = "A sentence that is a good deal longer than fifty bytes, with 100% and an_underscore";
  await addJournal(s.db, OWNER, { area: "health", text: `Start. ${long}. End.`, day: "2026-12-01", milestone: false }, "2026-12-22");
  assert.equal((await listJournal(s.db, { q: long.toUpperCase() })).length, 1);
  assert.equal((await listJournal(s.db, { q: "100_" })).length, 0);
});
