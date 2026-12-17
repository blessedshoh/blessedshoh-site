// The lab's state in the page address (Review Focus 3): every tutorial step survives a
// round trip, and a hostile or stale link loads its valid parts and names what it dropped.
import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULTS, FROM_GUIDE, clampSplit, decode, defaults, encode, fromGuide, hedgeAllowed } from "../src/lib/state.ts";

const CURVE = ["2 Yr", "5 Yr", "10 Yr"];
// Decision 7's tutorial steps, at the default cost and split. Hard-coded on purpose.
const STEPS = [
  ["long", "1", CURVE, "none", 1],
  ["short", "-1", CURVE, "none", 1],
  ["trend", "-delta(yield, 20)", ["10 Yr"], "none", 1],
  ["revert", "ts_zscore(yield, 250)", ["10 Yr"], "none", 1],
  ["compare", "rank(carry + rolldown)", CURVE, "none", 1],
  ["hedge", "rank(carry + rolldown)", CURVE, "parallel", 1],
  ["delay", "-delta(yield, 20)", ["10 Yr"], "none", 0],
];
const LAST = { lastDay: "2026-12-16" };

test("the defaults are the trend-10y example at 0.5 bp, delay 1, split 2010-01-01", () => {
  assert.deepEqual(DEFAULTS, {
    formula: "-delta(yield, 60)",
    tenors: ["10 Yr"],
    hedge: "none",
    costBp: 0.5,
    delay: 1,
    split: "2010-01-01",
  });
});

test("DEFAULTS can't be changed by accident; defaults() is a working copy", () => {
  assert.ok(Object.isFrozen(DEFAULTS) && Object.isFrozen(DEFAULTS.tenors));
  const copy = defaults();
  copy.tenors.push("2 Yr");
  assert.deepEqual(DEFAULTS.tenors, ["10 Yr"]);
  const decoded = decode("").state;
  decoded.tenors.push("5 Yr");
  assert.deepEqual(DEFAULTS.tenors, ["10 Yr"]);
});

for (const [id, formula, tenors, hedge, delay] of STEPS) {
  test(`tutorial step "${id}" round-trips through the address`, () => {
    const state = { formula, tenors, hedge, costBp: 0.5, delay, split: "2010-01-01" };
    assert.deepEqual(decode(encode(state), LAST), { state, dropped: [] });
  });
}

test("every setting round-trips, with the keys f, t, h, c, d and s in that order", () => {
  const state = {
    formula: "-ts_zscore(curvature, 250) * if(maturity == 5, 2, -1)",
    tenors: ["2 Yr", "5 Yr", "10 Yr"],
    hedge: "parallel_slope",
    costBp: 2.3,
    delay: 0,
    split: "2015-06-30",
  };
  const query = encode(state);
  assert.deepEqual([...new URLSearchParams(query).keys()], ["f", "t", "h", "c", "d", "s"]);
  assert.equal(new URLSearchParams(query).get("t"), "2 Yr,5 Yr,10 Yr");
  assert.deepEqual(decode(query, LAST), { state, dropped: [] });
  assert.deepEqual(decode("?" + query, LAST), { state, dropped: [] }, "a leading ? is fine");
});

test("an empty address is the defaults, with nothing dropped", () => {
  assert.deepEqual(decode("", LAST), { state: DEFAULTS, dropped: [] });
});

test("a hostile link loads its valid parts and names each dropped one", () => {
  const query = new URLSearchParams({
    f: "x".repeat(600),
    t: "2 Yr,4 Yr",
    h: "parallel",
    c: "99",
    d: "2",
    s: "1980-01-01",
  }).toString();
  const { state, dropped } = decode(query, LAST);
  assert.deepEqual(state, { ...DEFAULTS, tenors: ["2 Yr"] }, "the 2-year is kept, everything else falls back");
  assert.equal(dropped.length, 6, dropped.join(" | "));
  const named = (pattern) => assert.ok(dropped.some((d) => pattern.test(d)), `${pattern} in ${dropped.join(" | ")}`);
  named(/formula.*500/);
  named(/4 Yr/);
  named(/parallel.*2/);
  named(/cost.*99/);
  named(/delay.*2/);
  named(/split.*1980-01-01/);
});

test("each bad part is dropped on its own, and the rest of the link is kept", () => {
  const good = { formula: "rank(carry)", tenors: ["2 Yr", "10 Yr"], hedge: "parallel", costBp: 1.5, delay: 0, split: "2012-03-01" };
  const base = Object.fromEntries(new URLSearchParams(encode(good)));
  const cases = [
    ["f", "y".repeat(501), { formula: DEFAULTS.formula }],
    ["f", "   ", { formula: DEFAULTS.formula }],
    ["t", "4 Yr", { tenors: DEFAULTS.tenors, hedge: "none" }],
    ["h", "everything", { hedge: "none" }],
    ["c", "-0.1", { costBp: DEFAULTS.costBp }],
    ["c", "5.1", { costBp: DEFAULTS.costBp }],
    ["c", "0.55", { costBp: DEFAULTS.costBp }],
    ["c", "abc", { costBp: DEFAULTS.costBp }],
    ["c", "Infinity", { costBp: DEFAULTS.costBp }],
    ["d", "1.0", { delay: DEFAULTS.delay }],
    ["s", "2010-02-30", { split: DEFAULTS.split }],
    ["s", "1990-01-02", { split: DEFAULTS.split }],
    ["s", "2026-12-17", { split: DEFAULTS.split }],
    ["s", "20100101", { split: DEFAULTS.split }],
  ];
  for (const [key, value, changes] of cases) {
    const query = new URLSearchParams({ ...base, [key]: value }).toString();
    const { state, dropped } = decode(query, LAST);
    // A dropped tenor list can take the hedge with it: both are named.
    assert.deepEqual(state, { ...good, ...changes }, `${key}=${value}`);
    assert.ok(dropped.length >= 1, `${key}=${value} is named`);
  }
});

test("the slider's own values pass: 0, 5 and a step's float noise", () => {
  for (const [text, cost] of [["0", 0], ["5", 5], ["0.30000000000000004", 0.3], ["4.9", 4.9]]) {
    const { state, dropped } = decode(`c=${text}`, LAST);
    assert.equal(state.costBp, cost, text);
    assert.deepEqual(dropped, [], text);
  }
  assert.equal(new URLSearchParams(encode({ ...DEFAULTS, costBp: 0.1 + 0.2 })).get("c"), "0.3");
});

test("the split may run up to the last stored day, and stops at today's date by default", () => {
  assert.equal(decode("s=2026-12-16", LAST).state.split, "2026-12-16");
  assert.equal(decode("s=1990-01-03", LAST).state.split, "1990-01-03");
  assert.equal(decode("s=2999-01-01").state.split, DEFAULTS.split);
  assert.equal(decode("s=2999-01-01").dropped.length, 1);
});

test("tenors come back once each, in maturity order", () => {
  const { state, dropped } = decode("t=10 Yr,2 Yr,10 Yr", LAST);
  assert.deepEqual(state.tenors, ["2 Yr", "10 Yr"]);
  assert.deepEqual(dropped, []);
});

test("a dropped value is shown short, however long the link made it", () => {
  const { dropped } = decode(new URLSearchParams({ t: "Z".repeat(5000), h: "Q".repeat(5000) }).toString(), LAST);
  assert.equal(dropped.length, 2);
  for (const line of dropped) assert.ok(line.length < 200, line.length);
});

test("junk never throws", () => {
  for (const junk of ["%", "%E0%A4%A", "f=%ZZ", "&&&==", "t=,,,", "f", "c=", "d=", "s=", "t=", "h=", "__proto__=1", "constructor=1"]) {
    assert.doesNotThrow(() => decode(junk, LAST), junk);
    const { state } = decode(junk, LAST);
    assert.equal(typeof state.formula, "string", junk);
  }
  assert.doesNotThrow(() => decode(undefined));
  assert.doesNotThrow(() => decode(null));
  assert.doesNotThrow(() => decode("s=2020-01-01", { lastDay: "nonsense" }));
});

test("a formula of exactly 500 characters is kept, counted as the service counts them", () => {
  const formula = "1+".repeat(249) + "1"; // 499
  assert.equal(decode(new URLSearchParams({ f: formula + "1" }).toString(), LAST).state.formula, formula + "1");
  // 500 code points, but more UTF-16 units: the service counts code points.
  const wide = "𝑥".repeat(500);
  assert.equal(decode(new URLSearchParams({ f: wide }).toString(), LAST).state.formula, wide);
});

test("hedgeAllowed: parallel needs 2 maturities, parallel_slope needs 3", () => {
  assert.deepEqual(hedgeAllowed(["10 Yr"], "none"), { ok: true, reason: "" });
  assert.equal(hedgeAllowed(["10 Yr"], "parallel").ok, false);
  assert.match(hedgeAllowed(["10 Yr"], "parallel").reason, /at least 2/);
  assert.equal(hedgeAllowed(["2 Yr", "10 Yr"], "parallel").ok, true);
  assert.equal(hedgeAllowed(["2 Yr", "10 Yr"], "parallel_slope").ok, false);
  assert.match(hedgeAllowed(["2 Yr", "10 Yr"], "parallel_slope").reason, /at least 3/);
  assert.equal(hedgeAllowed(CURVE, "parallel_slope").ok, true);
  assert.equal(hedgeAllowed(CURVE, "sideways").ok, false);
});

test("from=guide is ignored by decode, named nowhere, and marks a guide link", () => {
  const plain = encode({ ...DEFAULTS, tenors: ["2 Yr", "10 Yr"], hedge: "parallel" });
  const guided = decode(`${plain}&${FROM_GUIDE}`, LAST);
  assert.deepEqual(guided, decode(plain, LAST));
  assert.deepEqual(guided.dropped, []);
  assert.equal(fromGuide(`${plain}&from=guide`), true);
  assert.equal(fromGuide(plain), false);
  assert.equal(fromGuide("from=elsewhere"), false);
  assert.equal(fromGuide(""), false);
  assert.equal(fromGuide(null), false);
  assert.equal(fromGuide("%E0%A4%A"), false); // a malformed escape never throws
});

test("clampSplit moves a split after the last stored day back to it, and nothing else", () => {
  assert.equal(clampSplit("2027-01-01", "2026-12-16"), "2026-12-16");
  assert.equal(clampSplit("2026-12-17", "2026-12-16"), "2026-12-16");
  assert.equal(clampSplit("2026-12-16", "2026-12-16"), "2026-12-16");
  assert.equal(clampSplit("2010-01-01", "2026-12-16"), "2010-01-01");
  // before the lab knows its last day, or if it is not a real day, the split stays
  assert.equal(clampSplit("2027-01-01", null), "2027-01-01");
  assert.equal(clampSplit("2027-01-01", undefined), "2027-01-01");
  assert.equal(clampSplit("2027-01-01", "2026-02-30"), "2027-01-01");
});

test("a link with many unknown maturities names three and counts the rest", () => {
  const { state, dropped } = decode("t=10 Yr,a,b,c,d,e");
  assert.deepEqual(state.tenors, ["10 Yr"]);
  assert.equal(dropped.length, 4);
  assert.match(dropped[0], /"a"/);
  assert.match(dropped[2], /"c"/);
  assert.equal(dropped[3], "2 more unknown maturities were dropped.");
});
