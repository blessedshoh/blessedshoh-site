// HQ's areas: which area an item is in, each area's status and journal, and what the front page says.
import assert from "node:assert/strict";
import { test } from "node:test";

import { getItem, listItems, saveItem } from "../src/lib/hq-db.ts";
import { record } from "../src/lib/hq-history.ts";
import { logTouch, setStage } from "../src/lib/hq-track.ts";
import { applyImport, applyUpdate, parseUpdate } from "../src/lib/hq-update.ts";
import { filterQuery, filtersFrom, importSql, parseExport } from "../src/lib/hq.ts";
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
