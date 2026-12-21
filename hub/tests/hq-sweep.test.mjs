// The email sweep's reading window, and how far it got.
import assert from "node:assert/strict";
import { test } from "node:test";

import { finishSweep, sweepAge, sweepWindow, sweptTo } from "../src/lib/hq-sweep.ts";
import { Invalid } from "../src/lib/validate.ts";
import { freshDb } from "./d1-shim.mjs";

const DAY = 86_400;
const NOW = Date.parse("2026-12-23T12:00:00Z");
const S = NOW / 1000;

test("the first sweep starts 30 days back and a window is 14 days at most", async () => {
  const { db } = freshDb();
  assert.equal(await sweptTo(db), null);
  assert.deepEqual(await sweepWindow(db, NOW), { from: S - 30 * DAY, upTo: S - 16 * DAY, behind: true });
});

test("windows follow each other without a gap until the sweep has caught up", async () => {
  const { db } = freshDb();
  const seen = [];
  for (let behind = true; behind; ) {
    const w = await sweepWindow(db, NOW);
    seen.push([w.from, w.upTo]);
    ({ behind } = await finishSweep(db, w.upTo, NOW));
  }
  assert.deepEqual(seen, [[S - 30 * DAY, S - 16 * DAY], [S - 16 * DAY, S - 2 * DAY], [S - 2 * DAY, S]]);
  assert.equal(await sweptTo(db), S);
});

test("a time that is not in the window is refused and the mark stays", async () => {
  const { db } = freshDb();
  await finishSweep(db, S - 16 * DAY, NOW);
  for (const bad of [S - 17 * DAY, S - 1 * DAY, S + 60, S - 10 * DAY + 0.5, NaN]) await assert.rejects(finishSweep(db, bad, NOW), Invalid);
  assert.equal(await sweptTo(db), S - 16 * DAY);
  await finishSweep(db, S - 16 * DAY, NOW); // the same answer twice is fine
});

test("a sweep takes a while: it can still be finished, and the minutes it took are not a backlog", async () => {
  const { db } = freshDb();
  const later = NOW + 20 * 60_000;
  assert.deepEqual(await finishSweep(db, (await sweepWindow(db, NOW)).upTo, later), { behind: true }); // two weeks are left
  await finishSweep(db, (await sweepWindow(db, NOW)).upTo, later);
  assert.deepEqual(await finishSweep(db, S, later), { behind: false });
  assert.equal(await sweptTo(db), S);
});

test("the age counts Shanghai days", async () => {
  const { db } = freshDb();
  assert.equal(await sweepAge(db, "2026-12-23"), null);
  const late = Date.parse("2026-12-20T17:00:00Z"); // 01:00 on the 21st in Shanghai
  for (let behind = true; behind; ) ({ behind } = await finishSweep(db, (await sweepWindow(db, late)).upTo, late));
  assert.equal(await sweepAge(db, "2026-12-23"), 2);
});
