// What the buttons and forms on HQ's front page and area pages do.
import assert from "node:assert/strict";
import { test } from "node:test";

import { listAreas, listJournal, setArea } from "../src/lib/hq-areas.ts";
import { setStatus } from "../src/lib/hq-db.ts";
import { areaAction, areasAction, reviewAction } from "../src/lib/hq-forms.ts";
import { listChanges } from "../src/lib/hq-history.ts";
import { importSql, parseExport } from "../src/lib/hq.ts";
import { Invalid } from "../src/lib/validate.ts";
import { freshDb } from "./d1-shim.mjs";

const OWNER = "owner@example.com";
const CHAT = "claude-connector";
const form = (fields) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, String(v));
  return f;
};
const area = async (db, id) => (await listAreas(db, true)).find((a) => a.id === id);

test("the review list: undo one change, or mark what is on the page as seen", async () => {
  const { raw, db } = freshDb();
  raw.exec(importSql(parseExport(JSON.stringify({ source: "career", items: [{ id: "app", type: "application", title: "Analyst", status: "idea" }] })), { overwrite: false, now: "2026-12-01 01:00:00" }));
  const id = raw.prepare("SELECT id FROM hq_items").get().id;
  await setStatus(db, CHAT, id, "submitted");
  await reviewAction(db, OWNER, form({ action: "undo", batch: (await listChanges(db))[0].batch }));
  assert.equal(raw.prepare("SELECT status FROM hq_items").get().status, "idea");
  await setStatus(db, CHAT, id, "submitted");
  await reviewAction(db, OWNER, form({ action: "seen", upto: (await listChanges(db, { unseen: true }))[0].id }));
  assert.deepEqual(await listChanges(db, { unseen: true }), []);
  await assert.rejects(reviewAction(db, OWNER, form({ action: "seen", upto: "x" })), Invalid);
  assert.equal(await reviewAction(db, OWNER, form({ action: "other" })), false);
});

test("the areas list: add, rename, archive and bring back", async () => {
  const { db } = freshDb();
  await areasAction(db, OWNER, form({ action: "area-add", name: "Side business" }));
  await areasAction(db, OWNER, form({ action: "area-rename", id: "side-business", name: "Shop" }));
  assert.equal((await area(db, "side-business")).name, "Shop");
  await areasAction(db, OWNER, form({ action: "area-archive", id: "side-business" }));
  assert.equal((await area(db, "side-business")).archived, 1);
  await areasAction(db, OWNER, form({ action: "area-restore", id: "side-business" }));
  assert.equal((await area(db, "side-business")).archived, 0);
  assert.equal(await areasAction(db, OWNER, form({ action: "undo" })), false);
});

test("saving only a goal leaves the status and its date alone", async () => {
  const { raw, db } = freshDb();
  await setArea(db, CHAT, "health", { status_line: "Fine", mood: "good" });
  raw.exec("UPDATE hq_areas SET status_at = '2026-10-01 00:00:00' WHERE id = 'health'");
  await areaAction(db, OWNER, "health", form({ action: "area", goal: "Sleep", status_line: "Fine", mood: "good" }));
  const h = await area(db, "health");
  assert.deepEqual([h.goal, h.status_at], ["Sleep", "2026-10-01 00:00:00"]);
  await areaAction(db, OWNER, "health", form({ action: "area", goal: "Sleep", status_line: "Better", mood: "good" }));
  assert.notEqual((await area(db, "health")).status_at, "2026-10-01 00:00:00");
  await areaAction(db, OWNER, "health", form({ action: "area", goal: "Sleep", status_line: "Better", mood: "good" })); // nothing changed: fine
  await assert.rejects(areaAction(db, OWNER, "health", form({ action: "area", goal: "", status_line: "", mood: "great" })), Invalid);
});

test("the journal form adds and removes entries in its own area only", async () => {
  const { db } = freshDb();
  await areaAction(db, OWNER, "health", form({ action: "journal", text: "Ran 5 km", day: "2026-12-01", milestone: "1" }));
  const [entry] = await listJournal(db);
  assert.deepEqual([entry.area, entry.day, entry.milestone], ["health", "2026-12-01", 1]);
  await areaAction(db, OWNER, "career", form({ action: "journal-delete", id: entry.id }));
  assert.equal((await listJournal(db)).length, 1);
  await areaAction(db, OWNER, "health", form({ action: "journal-delete", id: entry.id }));
  assert.equal((await listJournal(db)).length, 0);
  assert.equal(await areaAction(db, OWNER, "health", form({ action: "other" })), false);
});
