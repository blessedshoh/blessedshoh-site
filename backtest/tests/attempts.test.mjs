// The visitor's attempts in localStorage (Decision 5, Review Focus 2): one per distinct
// setting, the run's own key left out, the oldest evicted past 1,000, and a missing,
// full or corrupt store falls back to a count of 0 without ever throwing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { STORAGE_KEY, attempt, clear, earlier, keyOf, record, status } from "../src/lib/attempts.ts";

/** An in-memory Storage, with optional failures. */
function memory({ failGet = false, failSet = false, initial } = {}) {
  const items = new Map(initial === undefined ? [] : [[STORAGE_KEY, initial]]);
  return {
    items,
    getItem(k) {
      if (failGet) throw new Error("SecurityError: the operation is insecure");
      return items.has(k) ? items.get(k) : null;
    },
    setItem(k, v) {
      if (failSet) throw new Error("QuotaExceededError");
      items.set(k, String(v));
    },
    removeItem(k) {
      if (failGet) throw new Error("SecurityError: the operation is insecure");
      items.delete(k);
    },
  };
}

const STATE = { formula: "-delta( yield,60 )", tenors: ["10 Yr"], hedge: "none", costBp: 0.5, delay: 1, split: "2010-01-01" };
const key = (n) => keyOf(`f${n}`, STATE);
const stored = (store) => JSON.parse(store.items.get(STORAGE_KEY));

test("the key is the canonical formula, sorted tenors, hedge, cost, delay and split", () => {
  const k = keyOf("-delta(yield, 60)", { ...STATE, tenors: ["10 Yr", "2 Yr", "5 Yr"] });
  assert.equal(k, JSON.stringify(["-delta(yield, 60)", ["2 Yr", "5 Yr", "10 Yr"], "none", 0.5, 1, "2010-01-01"]));
  assert.equal(keyOf("x", { ...STATE, tenors: ["5 Yr", "2 Yr"] }), keyOf("x", { ...STATE, tenors: ["2 Yr", "5 Yr"] }));
  assert.notEqual(keyOf("x", STATE), keyOf("x", { ...STATE, delay: 0 }));
  assert.notEqual(keyOf("x", STATE), keyOf("x", { ...STATE, costBp: 0.6 }));
  assert.notEqual(keyOf("x", STATE), keyOf("x", { ...STATE, split: "2011-01-01" }));
  assert.notEqual(keyOf("x", STATE), keyOf("x", { ...STATE, hedge: "parallel" }));
  // The formula in the key is the service's canonical text, not what was typed.
  assert.ok(!keyOf("-delta(yield, 60)", STATE).includes(STATE.formula));
});

test("an empty store: status ok, no earlier attempts", () => {
  const store = memory();
  assert.equal(status(store), "ok");
  assert.deepEqual(earlier(store, key(1)), { count: 0, sharpes: [] });
});

test("the format on disk is {runs: [[key, sharpe], ...], evicted}", () => {
  const store = memory();
  record(store, key(1), 0.8);
  record(store, key(2), Number.NaN);
  assert.deepEqual(stored(store), { runs: [[key(1), 0.8], [key(2), null]], evicted: 0 });
});

test("a run's own key is left out of its earlier attempts", () => {
  const store = memory();
  record(store, key(1), 0.5);
  record(store, key(2), -0.25);
  assert.deepEqual(earlier(store, key(1)), { count: 1, sharpes: [-0.25] });
  assert.deepEqual(earlier(store, key(2)), { count: 1, sharpes: [0.5] });
  assert.deepEqual(earlier(store, key(3)), { count: 2, sharpes: [0.5, -0.25] });
});

test("running the same settings again does not count twice, and keeps the first Sharpe", () => {
  const store = memory();
  record(store, key(1), 0.5);
  record(store, key(1), 0.9);
  record(store, key(1), 0.9);
  assert.deepEqual(stored(store).runs, [[key(1), 0.5]]);
  assert.deepEqual(earlier(store, key(2)), { count: 1, sharpes: [0.5] });
});

test("a nan Sharpe is stored as null: it counts as a try but sends no Sharpe", () => {
  const store = memory();
  record(store, key(1), Number.NaN);
  record(store, key(2), null);
  record(store, key(3), Number.POSITIVE_INFINITY);
  record(store, key(4), 1.25);
  assert.deepEqual(stored(store).runs.map((r) => r[1]), [null, null, null, 1.25]);
  assert.deepEqual(earlier(store, key(5)), { count: 4, sharpes: [1.25] });
});

test("the 1,001st key evicts the oldest and counts it in evicted", () => {
  const store = memory();
  for (let n = 1; n <= 1000; n++) record(store, key(n), n / 1000);
  assert.equal(stored(store).runs.length, 1000);
  assert.equal(stored(store).evicted, 0);
  record(store, key(1001), 1.001);
  const after = stored(store);
  assert.equal(after.runs.length, 1000);
  assert.equal(after.evicted, 1);
  assert.equal(after.runs[0][0], key(2), "the oldest went");
  assert.equal(after.runs.at(-1)[0], key(1001));
  // The evicted try still counts; its Sharpe is gone.
  const sent = earlier(store, key(9999));
  assert.equal(sent.count, 1001);
  assert.equal(sent.sharpes.length, 1000);
  assert.equal(sent.sharpes[0], 0.002);
  assert.equal(sent.sharpes.at(-1), 1.001);
  // Its own key is one of the stored 1,000, so it sends 999 Sharpes and a count of 1,000.
  assert.deepEqual(
    [earlier(store, key(1001)).count, earlier(store, key(1001)).sharpes.length],
    [1000, 999],
  );
});

test("the count is capped at 1,000,000", () => {
  const store = memory({ initial: JSON.stringify({ runs: [[key(1), 0.1], [key(2), 0.2]], evicted: 999_999 }) });
  assert.deepEqual(earlier(store, key(3)), { count: 1_000_000, sharpes: [0.1, 0.2] });
  assert.equal(earlier(store, key(1)).count, 1_000_000);
  const huge = memory({ initial: JSON.stringify({ runs: [], evicted: 5_000_000 }) });
  assert.equal(earlier(huge, key(1)).count, 1_000_000);
});

test("Sharpes the service would refuse are not sent, though the tries still count", () => {
  const store = memory({ initial: JSON.stringify({ runs: [[key(1), 150], [key(2), -100], [key(3), 0.4]], evicted: 0 }) });
  assert.deepEqual(earlier(store, key(9)), { count: 3, sharpes: [-100, 0.4] });
});

test("a storage whose getItem throws: unavailable, count 0, never throws", () => {
  const store = memory({ failGet: true });
  assert.equal(status(store), "unavailable");
  assert.deepEqual(earlier(store, key(1)), { count: 0, sharpes: [] });
  assert.doesNotThrow(() => record(store, key(1), 0.5));
  assert.equal(record(store, key(1), 0.5), false);
  assert.doesNotThrow(() => clear(store));
  assert.equal(clear(store), false);
});

test("no storage at all (localStorage missing): unavailable, count 0", () => {
  for (const store of [null, undefined, {}, { getItem: 1 }]) {
    assert.equal(status(store), "unavailable");
    assert.deepEqual(earlier(store, key(1)), { count: 0, sharpes: [] });
    assert.equal(record(store, key(1), 0.5), false);
    assert.equal(clear(store), false);
  }
});

test("a full store (setItem throws): unavailable, and recording reports false without throwing", () => {
  const store = memory({ failSet: true });
  assert.equal(status(store), "unavailable");
  assert.equal(record(store, key(1), 0.5), false);
  assert.deepEqual(earlier(store, key(2)), { count: 0, sharpes: [] });
});

test("junk in the store: unavailable and count 0, then the next run resets it", () => {
  const junk = [
    "{junk",
    "null",
    "42",
    '"text"',
    "[]",
    '{"runs": 3, "evicted": 0}',
    '{"runs": [], "evicted": -1}',
    '{"runs": [], "evicted": 1.5}',
    '{"runs": [], "evicted": "2"}',
    '{"runs": [[1, 0.5]], "evicted": 0}',
    '{"runs": [["k", "0.5"]], "evicted": 0}',
    '{"runs": [["k"]], "evicted": 0}',
    '{"runs": [["k", 0.5, 9]], "evicted": 0}',
    '{"runs": [null], "evicted": 0}',
    '{"runs": []}',
  ];
  for (const initial of junk) {
    const store = memory({ initial });
    assert.equal(status(store), "unavailable", initial);
    assert.deepEqual(earlier(store, key(1)), { count: 0, sharpes: [] }, initial);
    assert.equal(record(store, key(1), 0.5), true, initial);
    assert.deepEqual(stored(store), { runs: [[key(1), 0.5]], evicted: 0 }, initial);
    assert.equal(status(store), "ok", initial);
  }
});

test("a store another tab wrote with duplicate keys counts each key once", () => {
  const store = memory({ initial: JSON.stringify({ runs: [[key(1), 0.1], [key(1), 0.2], [key(2), 0.3]], evicted: 0 }) });
  assert.deepEqual(earlier(store, key(3)), { count: 2, sharpes: [0.1, 0.3] });
});

test("clear empties the store", () => {
  const store = memory();
  record(store, key(1), 0.5);
  assert.equal(clear(store), true);
  assert.equal(store.items.has(STORAGE_KEY), false);
  assert.deepEqual(earlier(store, key(2)), { count: 0, sharpes: [] });
  assert.equal(status(store), "ok");
});

test("status leaves nothing behind", () => {
  const store = memory();
  status(store);
  assert.equal(store.items.size, 0);
  record(store, key(1), 0.5);
  status(store);
  assert.deepEqual([...store.items.keys()], [STORAGE_KEY]);
});

test("float noise in the cost makes no new attempt", () => {
  const state = { tenors: ["10 Yr"], hedge: "none", delay: 1, split: "2010-01-01" };
  assert.equal(keyOf("x", { ...state, costBp: 0.1 + 0.2 }), keyOf("x", { ...state, costBp: 0.3 }));
  assert.notEqual(keyOf("x", { ...state, costBp: 0.3 }), keyOf("x", { ...state, costBp: 0.4 }));
});

test("attempt reads the earlier tries before the call and records only a result", async () => {
  const store = memory();
  record(store, "a", 0.5);
  let seen;
  const result = await attempt(store, "b", async (tries) => ((seen = structuredClone(tries)), { sharpe: 1.5 }), (r) => r.sharpe);
  assert.deepEqual(result, { sharpe: 1.5 });
  assert.deepEqual(seen, { count: 1, sharpes: [0.5] }, "the call sees only the earlier try");
  assert.deepEqual(earlier(store, ""), { count: 2, sharpes: [0.5, 1.5] }, "then this one is kept");
});

test("attempt records nothing when the call answers with no result, throws or is aborted", async () => {
  const store = memory();
  assert.equal(await attempt(store, "a", async () => null, () => 1), null);
  await assert.rejects(attempt(store, "a", async () => { throw new Error("network down"); }, () => 1));
  await assert.rejects(attempt(store, "a", async () => { throw new DOMException("aborted", "AbortError"); }, () => 1));
  assert.deepEqual(earlier(store, ""), { count: 0, sharpes: [] });
});
