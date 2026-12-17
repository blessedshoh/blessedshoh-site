// The lab page's pure helpers: cumulating the API's daily P/L, offsetting the bootstrap band,
// reading the run and check answers without trusting their shape, and the in-flight call
// that times out or is replaced. Every expected value is worked by hand in the comments.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  bandRows,
  contributions,
  cumulate,
  cumulativeBefore,
  readCheck,
  readRun,
  splitPoints,
  verdictReasons,
  yearFraction,
  READ_MESSAGE,
} from "../src/lib/results.ts";
import { createFlight, TIMEOUT_MESSAGE } from "../src/lib/flight.ts";

const DAYS = ["2010-01-04", "2010-01-05", "2010-01-06", "2010-01-07", "2010-01-08"];

test("cumulate starts at the first live day and skips the null days", () => {
  // null (warm-up), 100, -30, 50, null (the last day): 100, 100 - 30 = 70, 70 + 50 = 120.
  assert.deepEqual(cumulate(DAYS, [null, 100, -30, 50, null]), [
    { day: "2010-01-05", value: 100 },
    { day: "2010-01-06", value: 70 },
    { day: "2010-01-07", value: 120 },
  ]);
  // A null inside the live days adds nothing and draws no point: 100, then 100 + 50 = 150.
  assert.deepEqual(cumulate(DAYS, [null, 100, null, 50, null]), [
    { day: "2010-01-05", value: 100 },
    { day: "2010-01-07", value: 150 },
  ]);
  assert.deepEqual(cumulate(DAYS, [null, null, null, null, null]), []);
  // Days and P/L of different lengths: only the pairs that exist.
  assert.deepEqual(cumulate(DAYS.slice(0, 2), [5, 6, 7]), [
    { day: "2010-01-04", value: 5 },
    { day: "2010-01-05", value: 11 },
  ]);
});

test("cumulativeBefore is the real cumulative P/L on the last day before the split", () => {
  const points = [
    { day: "2010-01-05", value: 100 },
    { day: "2010-01-06", value: 70 },
    { day: "2010-01-07", value: 120 },
  ];
  assert.equal(cumulativeBefore(points, "2010-01-07"), 70); // the split day itself is out of sample
  assert.equal(cumulativeBefore(points, "2010-01-06"), 100);
  assert.equal(cumulativeBefore(points, "2010-01-05"), 0); // nothing before: no offset
  assert.equal(cumulativeBefore(points, "2011-01-01"), 120);
  assert.equal(cumulativeBefore([], "2010-01-01"), 0);
});

test("bandRows offsets each row and drops rows the library left undefined", () => {
  // Offset 70: -10 + 70 = 60, 5 + 70 = 75, 20 + 70 = 90. The second row holds a null (nan).
  assert.deepEqual(
    bandRows(["2010-01-29", "2010-02-26"], [[-10, 5, 20], [null, 1, 2]], 70),
    [{ day: "2010-01-29", low: 60, mid: 75, high: 90 }],
  );
  // No offset for the in-sample band, which starts at zero on the first live day.
  assert.deepEqual(bandRows(["1990-01-31"], [[-1.5, 0, 2.5]], 0), [{ day: "1990-01-31", low: -1.5, mid: 0, high: 2.5 }]);
  assert.deepEqual(bandRows([], [], 10), []);
});

test("splitPoints cuts the line at the split and joins the halves at the last in-sample day", () => {
  const a = { day: "2009-12-30", value: 1 };
  const b = { day: "2009-12-31", value: 2 };
  const c = { day: "2010-01-04", value: 3 };
  assert.deepEqual(splitPoints([a, b, c], "2010-01-01"), { inSample: [a, b], outOfSample: [b, c] });
  assert.deepEqual(splitPoints([a, b, c], "2009-12-31"), { inSample: [a], outOfSample: [a, b, c] });
  assert.deepEqual(splitPoints([a, b, c], "2009-01-01"), { inSample: [], outOfSample: [a, b, c] });
  assert.deepEqual(splitPoints([a, b, c], "2011-01-01"), { inSample: [a, b, c], outOfSample: [] });
});

test("yearFraction places a day on a year axis", () => {
  assert.equal(yearFraction("2000-01-01"), 2000);
  // 2001 is not a leap year; 2 July is day 183, so 182 days have passed: 2001 + 182/365.
  assert.equal(yearFraction("2001-07-02"), 2001 + 182 / 365);
  // 2000 is a leap year; 31 December is day 366: 2000 + 365/366.
  assert.equal(yearFraction("2000-12-31"), 2000 + 365 / 366);
});

test("contributions shows funding and costs as what they take away", () => {
  // pnl = carry_roll + rates - funding - costs = 10 - 5 - 2 - 1 = 2, the sum of the values.
  const rows = contributions([["carry_roll", 10], ["rates", -5], ["funding", 2], ["costs", 1]]);
  assert.deepEqual(
    rows.map((r) => [r.name, r.value]),
    [["carry_roll", 10], ["rates", -5], ["funding", -2], ["costs", -1]],
  );
  assert.deepEqual(
    rows.map((r) => r.label),
    ["Carry and roll-down", "Rate moves", "Funding", "Costs"],
  );
  // A part the library left undefined stays undefined; one the lab doesn't know keeps its name.
  assert.deepEqual(contributions([["carry_roll", null], ["other", 3]]), [
    { name: "carry_roll", label: "Carry and roll-down", value: null },
    { name: "other", label: "other", value: 3 },
  ]);
});

// ----- the run answer -------------------------------------------------------------------

function metrics() {
  return {
    annualPnl: 1,
    annualVol: 2,
    sharpe: 0.5,
    maxDrawdown: 3,
    maxDrawdownDays: 4,
    turnover: 5,
    avgAbsDv01: [6, null],
    pnlByYear: [[2010, 7]],
    parts: [["carry_roll", 8], ["rates", 9], ["funding", 1], ["costs", 1]],
  };
}
function boot() {
  return {
    nPaths: 1000,
    meanBlock: 3.5,
    sharpe: { p5: -1, p50: 0, p95: 1 },
    annualPnl: { p5: -1, p50: 0, p95: 1 },
    maxDrawdown: { p5: 1, p50: 2, p95: 3 },
    bandDays: ["2010-01-29"],
    band: [[-1, 0, 1]],
    reason: "",
  };
}
function goodRun() {
  return {
    formula: "-delta(yield, 60)",
    words: "minus the change in the yield over the last 60 days",
    lastDay: "2026-12-16",
    split: "2010-01-01",
    days: ["2009-12-31", "2010-01-04"],
    pnl: [null, 12.5],
    metrics: { inSample: metrics(), outOfSample: metrics(), full: metrics() },
    bootstrap: { inSample: boot(), outOfSample: boot(), full: boot() },
    random: { nShifts: 1000, shareInSample: 0.47, shareOutOfSample: null, sharpesInSample: [], sharpesOutOfSample: [], reason: "" },
    deflated: { trials: 1, sharpe: 0.5, benchmark: 0, excessSharpe: 0.5, probability: 0.9, pValue: 0.1, deflated: false, reason: "no earlier tries" },
    sensitivity: { lines: [{ ordinal: 0, base: 60, isWindow: true, values: [30, 60, 120], sharpes: [0.1, null, 0.2], reason: "" }] },
    verdict: { label: "looks like luck", reasons: ["a reason"], sentence: "a sentence." },
  };
}

test("readRun passes a well-formed answer through unchanged", () => {
  const body = goodRun();
  const read = readRun(body);
  assert.ok("run" in read);
  assert.equal(read.run, body);
});

test("readRun turns null, junk or a missing part into a sentence instead of a TypeError", () => {
  const broken = [
    null,
    "text",
    [],
    {},
    { ...goodRun(), verdict: null },
    { ...goodRun(), verdict: { label: "x", reasons: "not a list", sentence: "y" } },
    { ...goodRun(), pnl: [null] }, // one value for two days
    { ...goodRun(), pnl: [null, "12"] },
    { ...goodRun(), days: ["2009-12-31", 7] },
    { ...goodRun(), metrics: { inSample: metrics(), full: metrics() } },
    { ...goodRun(), metrics: { ...goodRun().metrics, full: { ...metrics(), pnlByYear: [[2010]] } } },
    { ...goodRun(), bootstrap: { ...goodRun().bootstrap, outOfSample: { ...boot(), band: [[1, 2]] } } },
    { ...goodRun(), bootstrap: { ...goodRun().bootstrap, inSample: { ...boot(), bandDays: [] } } }, // one row, no day
    { ...goodRun(), random: { reason: "" } },
    { ...goodRun(), deflated: { ...goodRun().deflated, pValue: "0.1" } },
    { ...goodRun(), sensitivity: { lines: [{ ordinal: 0, base: 60, values: [1], sharpes: [], reason: "" }] } },
    { ...goodRun(), lastDay: 20261216 },
  ];
  for (const body of broken) {
    const read = readRun(body);
    assert.deepEqual(read, { problem: READ_MESSAGE }, JSON.stringify(body)?.slice(0, 120));
  }
});

test("readCheck accepts the two answers check gives, and nothing else", () => {
  const ok = { formula: "rank(carry)", words: "the rank of the carry", numbers: [], lastDay: "2026-12-16" };
  assert.deepEqual(readCheck(ok), { check: ok });
  const problem = { error: { message: "unknown field `x`", position: 0, suggestion: null, name: null }, lastDay: "2026-12-16" };
  assert.deepEqual(readCheck(problem), { check: problem });
  for (const body of [null, {}, { formula: "x" }, { error: { message: 3 }, lastDay: "2026-12-16" }, { error: { message: "m", position: "0", suggestion: null, name: null }, lastDay: "d" }]) {
    assert.deepEqual(readCheck(body), { problem: READ_MESSAGE });
  }
});

// ----- the call in flight ---------------------------------------------------------------

function clock() {
  let next = 1;
  const timers = new Map();
  return {
    set: (fn, ms) => {
      const id = next++;
      timers.set(id, { fn, ms });
      return id;
    },
    clear: (id) => timers.delete(id),
    fire: () => {
      for (const [id, t] of [...timers]) {
        timers.delete(id);
        t.fn();
      }
    },
    timers,
  };
}

test("a new call aborts the one in flight, which did not time out", () => {
  const c = clock();
  const flight = createFlight(60_000, c.set, c.clear);
  const first = flight.start();
  const second = flight.start();
  assert.equal(first.signal.aborted, true);
  assert.equal(first.timedOut(), false);
  assert.equal(second.signal.aborted, false);
  assert.equal(c.timers.size, 1); // the first call's timer was cleared
  assert.equal([...c.timers.values()][0].ms, 60_000);
});

test("a call still in flight after the limit is aborted and says it timed out", () => {
  const c = clock();
  const flight = createFlight(60_000, c.set, c.clear);
  const call = flight.start();
  c.fire();
  assert.equal(call.signal.aborted, true);
  assert.equal(call.timedOut(), true);
  assert.match(TIMEOUT_MESSAGE, /60 s/);
});

test("a finished call clears its timer and is not aborted by the next one", () => {
  const c = clock();
  const flight = createFlight(60_000, c.set, c.clear);
  const call = flight.start();
  call.finish();
  assert.equal(c.timers.size, 0);
  flight.start();
  assert.equal(call.signal.aborted, false);
  flight.cancel();
  assert.equal(c.timers.size, 0);
});

test("verdictReasons: one reason the sentence already says is not listed again", () => {
  const reason = "the in-sample Sharpe is -0.12, not above 0";
  const noEdge = { label: "No in-sample edge", reasons: [reason], sentence: `${reason}, so there is no in-sample edge.` };
  assert.deepEqual(verdictReasons(noEdge), []);
  // one reason the sentence does not contain is listed, word for word
  const luck = {
    label: "Looks like luck",
    reasons: ["beat 41% of random strategies out of sample, below the 90% needed"],
    sentence: "beat 41% of random strategies; p = 0.20; fell from 0.80 to 0.10 out of sample, so this looks like luck.",
  };
  assert.deepEqual(verdictReasons(luck), luck.reasons);
  // two or more reasons are always listed; none is none
  const two = { ...luck, reasons: [...luck.reasons, "deflated p = 0.20, above the limit 0.05"] };
  assert.deepEqual(verdictReasons(two), two.reasons);
  assert.deepEqual(verdictReasons({ ...luck, reasons: [] }), []);
});
