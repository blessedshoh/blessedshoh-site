// The formula box's help: the name being typed and its suggestions, the name under the
// pointer and its description, where an error points, and which guide entry it links to.
import assert from "node:assert/strict";
import { test } from "node:test";

import { applySuggestion, describe as describeName, guideHref, nameUnder, pointAt, suggestions, typingAt } from "../src/lib/formula-help.ts";

const NAMES = ["yield", "returns", "carry", "rolldown", "y3m", "y2", "delay", "delta", "ts_mean", "ts_std", "rank"];

test("typingAt finds the name the caret is in, both sides of it", () => {
  // "rank(car|ry" : the word is "carry" from 5 to 10; the prefix typed so far is "car".
  assert.deepEqual(typingAt("rank(carry", 8), { start: 5, end: 10, prefix: "car" });
  assert.deepEqual(typingAt("ts_m", 4), { start: 0, end: 4, prefix: "ts_m" });
  assert.equal(typingAt("rank(", 5), null); // nothing typed after the bracket
  assert.equal(typingAt("delta(yield, 20", 15), null); // a number is not a name
  assert.equal(typingAt("", 0), null);
});

test("suggestions are the names that start with the prefix, in the language's order", () => {
  assert.deepEqual(suggestions("de", NAMES), ["delay", "delta"]);
  assert.deepEqual(suggestions("y", NAMES), ["yield", "y3m", "y2"]);
  assert.deepEqual(suggestions("TS_", NAMES), ["ts_mean", "ts_std"]);
  assert.deepEqual(suggestions("rank", NAMES), []); // already complete, nothing to offer
  assert.deepEqual(suggestions("zz", NAMES), []);
  assert.deepEqual(suggestions("", NAMES), []);
  assert.equal(suggestions("y", NAMES, 2).length, 2);
});

test("applySuggestion replaces the whole word and opens a bracket for an operator", () => {
  // "rank(car|ry + 1)": the word 5..10 becomes "carry"; caret after it at 10.
  assert.deepEqual(applySuggestion("rank(carry + 1)", { start: 5, end: 10 }, "carry", false), { text: "rank(carry + 1)", caret: 10 });
  // "-del" becomes "-delta(" with the caret inside the bracket: 1 + 6 = 7.
  assert.deepEqual(applySuggestion("-del", { start: 1, end: 4 }, "delta", true), { text: "-delta(", caret: 7 });
  // A bracket already there is not doubled: "ts_m(returns, 5)" -> "ts_mean(returns, 5)", caret 8.
  assert.deepEqual(applySuggestion("ts_m(returns, 5)", { start: 0, end: 4 }, "ts_mean", true), { text: "ts_mean(returns, 5)", caret: 8 });
});

test("nameUnder is the name that covers the character, or nothing", () => {
  const text = "-delta(yield, 20)";
  assert.equal(nameUnder(text, 0), null); // "-"
  assert.equal(nameUnder(text, 1), "delta");
  assert.equal(nameUnder(text, 5), "delta");
  assert.equal(nameUnder(text, 6), null); // "("
  assert.equal(nameUnder(text, 9), "yield");
  assert.equal(nameUnder(text, 14), null); // "2", a number
  assert.equal(nameUnder(text, 99), null);
  assert.equal(nameUnder(text, -1), null);
});

test("describe reads a name's entry from the snapshot", () => {
  assert.deepEqual(describeName("carry"), { name: "carry", signature: "carry", text: "the carry (percent). Lookback: none." });
  assert.deepEqual(describeName("ts_mean"), {
    name: "ts_mean",
    signature: "ts_mean(series, window)",
    text: "Average over a trailing window. Lookback: the window you give it (1 to 2520 days).",
  });
  assert.equal(describeName("nothing"), null);
});

test("pointAt splits the formula around the character an error points at, by code point", () => {
  assert.deepEqual(pointAt("rank(carry + rolldwn)", 13), { before: "rank(carry + ", at: "r", after: "olldwn)" });
  assert.deepEqual(pointAt("rank(", 5), { before: "rank(", at: "", after: "" }); // ends too early
  // The service counts code points: "é" is one, so position 2 is "x" (not the second half of a pair).
  assert.deepEqual(pointAt("🙂éx", 2), { before: "🙂é", at: "x", after: "" });
  assert.equal(pointAt("rank(", null), null);
});

test("guideHref links a known name to its entry and anything else to the reference", () => {
  assert.equal(guideHref("ts_mean"), "/guide#ref-ts_mean");
  assert.equal(guideHref("carry"), "/guide#ref-carry");
  assert.equal(guideHref(null), "/guide#reference");
  assert.equal(guideHref("not_a_name"), "/guide#reference");
});
