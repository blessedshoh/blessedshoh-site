// The formula guide (Task C2): the snapshot, the reference, the tutorial prose and the
// "Try it" links. The guide is rendered at request time by guide.astro from renderGuide();
// the tests read that same HTML, so what they check is what a visitor gets.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import snapshot from "../src/data/language.json" with { type: "json" };
import { tutorialText, mistakes } from "../src/data/guide-text.ts";
import { renderGuide } from "../src/lib/guide-render.ts";
import { anchor, field, lookback, names, operator, tryLink } from "../src/lib/language.ts";
import { snapshotText, withoutLastDay } from "../scripts/language.mjs";
import { decode } from "../src/lib/state.ts";
import { money, signedMoney, signedNumber } from "../src/lib/format.ts";

const html = renderGuide();
const unescape = (s) => s.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'");

test("the snapshot has no lastDay (the site learns it from each response)", () => {
  assert.equal("lastDay" in snapshot, false);
  const text = readFileSync(new URL("../src/data/language.json", import.meta.url), "utf8");
  assert.ok(text.endsWith("\n"));
  assert.equal(snapshotText({ ...snapshot, lastDay: "2030-01-01" }), text);
  assert.deepEqual(withoutLastDay({ a: 1, lastDay: "x" }), { a: 1 });
});

test("every snapshot name has a reference entry, and every entry is a snapshot name", () => {
  const ids = [...html.matchAll(/\bid="ref-([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...ids].sort(), [...names()].sort());
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(names().length, snapshot.fields.length + snapshot.operators.length);
  assert.match(html, /\bid="reference"/);
  for (const name of names()) assert.equal(anchor(name), `ref-${name}`);
});

test("language.ts looks names up and gives each a lookback", () => {
  assert.equal(field("yield").name, "yield");
  assert.equal(operator("delta").kind, "time");
  assert.equal(field("delta"), undefined);
  assert.equal(operator("yield"), undefined);
  assert.equal(lookback("yield"), "none");
  assert.equal(lookback("level"), "250 days (the factor fit)");
  assert.match(lookback("delta"), /window/);
  assert.equal(lookback("rank"), "none");
});

test("every tutorial id has prose, and the prose has no other ids", () => {
  assert.deepEqual(Object.keys(tutorialText).sort(), snapshot.tutorial.map((s) => s.id).sort());
  for (const step of snapshot.tutorial) assert.ok(tutorialText[step.id].text.length > 0, step.id);
});

test("every Try it link decodes back to the step's settings", () => {
  const steps = [...snapshot.tutorial, ...snapshot.examples];
  for (const step of steps) {
    const href = tryLink(step);
    assert.ok(href.startsWith("/?"), href);
    assert.ok(href.endsWith("&from=guide"), `${step.id} is counted as a guide try`);
    assert.ok(html.includes(`href="${href.replaceAll("&", "&amp;")}"`), `the page links ${step.id}`);
    const { state, dropped } = decode(href.slice(2), { lastDay: "2026-12-16" });
    assert.deepEqual(dropped, [], step.id);
    assert.equal(state.formula, step.formula);
    assert.deepEqual(state.tenors, step.tenors);
    assert.equal(state.hedge, step.hedge);
    assert.equal(state.delay, step.delay ?? 1);
    assert.equal(state.costBp, 0.5);
    assert.equal(state.split, "2010-01-01");
  }
  // every link on the page is one of those
  const hrefs = [...html.matchAll(/href="(\/\?[^"]+)"/g)].map((m) => unescape(m[1]));
  assert.equal(hrefs.length, steps.length);
});

test("formulas on the page are the snapshot's, never typed in", () => {
  assert.ok(html.includes(snapshot.examples.find((e) => e.id === "butterfly").formula));
  assert.ok(!html.includes("-ts_zscore(curvature"));
});

test("the worked example shows the library's numbers and says how they are held", () => {
  const w = snapshot.worked;
  assert.ok(html.includes(w.day));
  assert.ok(html.includes(w.formula));
  for (const row of w.rows) assert.ok(html.includes(`>${row.tenor}<`), row.tenor);
  for (const row of w.rows) {
    const cells = `<td>${row.tenor}</td><td>${signedNumber(row.value, 2)}</td><td>${signedMoney(row.sized)}</td><td>${signedMoney(row.held)}</td>`;
    assert.ok(html.includes(cells), `${row.tenor}'s row is in the table`);
  }
  const abs = (k) => w.rows.reduce((t, r) => t + Math.abs(r[k]), 0);
  const sum = (k) => w.rows.reduce((t, r) => t + r[k], 0);
  assert.ok(html.includes(`<td>${money(abs("sized"))}</td><td>${money(abs("held"))}</td>`), "the gross row");
  assert.ok(html.includes(`<td>${signedMoney(sum("sized"))}</td><td>${signedMoney(sum("held"))}</td>`), "the sum row");
  assert.match(html, /next close/);
  assert.match(html, /delay of 1/);
  // order: hedge the values, then scale; only the last column is held
  assert.ok(html.indexOf("The hedge is applied to those values") < html.indexOf("The result is scaled to the book"));
  assert.match(html, /Held position \(hedged, scaled to the book\)/);
  assert.match(html, /The lab does not hold it/);
  assert.doesNotMatch(html, /Both the sized/);
});

test("the common mistakes are the three named in the brief", () => {
  assert.equal(mistakes.length, 3);
  for (const m of mistakes) assert.ok(html.includes(`id="${m.id}"`), m.id);
  assert.match(html, /almost always zero/i);
  assert.match(html, /longer than the (data|history)/i);
  assert.match(html, /high yield/i);
});

test("the guide makes no claim that a formula works or is profitable", () => {
  assert.doesNotMatch(html, /profit|\bworks\b|\bproven\b|guaranteed|makes? money|beats the market/i);
});
