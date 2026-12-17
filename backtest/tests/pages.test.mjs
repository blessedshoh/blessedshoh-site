// The methodology and limits pages state library constants. When the sibling backtestlab
// checkout is there, every constant named on a page is read from the Python source and compared;
// where it is not (CI), those tests skip. The page text itself is checked either way.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import language from "../src/data/language.json" with { type: "json" };
import { MAX_ABS_SHARPE, MAX_COUNT, MAX_SHARPES } from "../src/lib/attempts.ts";
import { EVENTS } from "../src/lib/track.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const LIB = new URL("../../../backtestlab/src/backtestlab/", import.meta.url);
const haveLib = existsSync(new URL("luck/verdict.py", LIB));
const skip = haveLib ? false : "the sibling backtestlab checkout is not available";
const methodology = read("../src/pages/methodology.astro");
const limits = read("../src/pages/limits.astro");

/** A module constant's value from the Python source: `NAME = 10_000.0` gives 10000. */
function libConstant(file, name) {
  const m = read(new URL(file, LIB).href).match(new RegExp(`^${name} *(?::[^=]+)?= *([0-9_./ ]+?)\\s*(?:#.*)?$`, "m"));
  assert.ok(m, `${name} not found in ${file}`);
  const text = m[1].replaceAll("_", "").trim();
  if (text.includes("/")) {
    const [a, b] = text.split("/").map(Number);
    return a / b;
  }
  return Number(text);
}
/** The same names as the pages print them: `<code>NAME = value</code>`, commas allowed. */
function pageConstant(source, name) {
  const m = source.match(new RegExp(`<code>${name} = ([0-9.,/ ]+)</code>`));
  assert.ok(m, `${name} is not stated on the page as <code>${name} = ...</code>`);
  const text = m[1].replaceAll(",", "").trim();
  if (text.includes("/")) {
    const [a, b] = text.split("/").map(Number);
    return a / b;
  }
  return Number(text);
}

const STATED = [
  ["luck/verdict.py", "P_VALUE_MAX"],
  ["luck/verdict.py", "RANDOM_SHARE_MIN"],
  ["luck/verdict.py", "OUT_OF_SAMPLE_RATIO_MIN"],
  ["backtest.py", "BOOK_DV01"],
  ["metrics.py", "TRADING_DAYS"],
  ["luck/bootstrap.py", "MAX_PATHS"],
  ["luck/shifts.py", "MAX_SHIFTS"],
  ["luck/deflated.py", "MAX_COUNT"],
  ["luck/deflated.py", "MAX_SHARPES"],
  ["luck/deflated.py", "MAX_ABS_SHARPE"],
  ["luck/sensitivity.py", "STEPS"],
  ["luck/sensitivity.py", "MAX_NUMBERS"],
];

for (const [file, name] of STATED) {
  test(`methodology states ${name} as the library has it`, { skip }, () => {
    assert.equal(pageConstant(methodology, name), libConstant(file, name));
  });
}

test("the page's own spans: shift offset and factor window match the library's defaults", { skip }, () => {
  const shifts = read(new URL("luck/shifts.py", LIB).href);
  assert.match(shifts, /min_offset: int = 252/);
  assert.ok(methodology.includes("<code>min_offset = 252</code>"));
  const factors = read(new URL("factors.py", LIB).href);
  assert.match(factors, /window: int = 250/);
  assert.ok(methodology.includes("<code>window = 250</code>"));
});

test("the site's attempt caps equal the library's", { skip }, () => {
  assert.equal(MAX_COUNT, libConstant("luck/deflated.py", "MAX_COUNT"));
  assert.equal(MAX_SHARPES, libConstant("luck/deflated.py", "MAX_SHARPES"));
  assert.equal(MAX_ABS_SHARPE, libConstant("luck/deflated.py", "MAX_ABS_SHARPE"));
});

test("the language snapshot's run sizes equal the library's", { skip }, () => {
  assert.equal(language.limits.bootstrap, libConstant("luck/bootstrap.py", "MAX_PATHS"));
  assert.equal(language.limits.random, libConstant("luck/shifts.py", "MAX_SHIFTS"));
});

test("the verdict labels on the page are the library's", { skip }, () => {
  const verdict = read(new URL("luck/verdict.py", LIB).href);
  for (const label of ["no in-sample edge", "looks like luck", "these tests don't point to luck"]) {
    assert.ok(verdict.includes(`"${label}"`), label);
    assert.ok(methodology.includes(label), label);
  }
});

test("the attempts storage key on the page is the site's", () => {
  assert.ok(methodology.includes("backtest.attempts.v1"));
  assert.match(read("../src/lib/attempts.ts"), /STORAGE_KEY = "backtest\.attempts\.v1"/);
});

test("the pages are written, name their library and never claim success", () => {
  for (const [name, text] of [["methodology", methodology], ["limits", limits]]) {
    assert.ok(!text.includes("Coming soon"), name);
    assert.ok(text.includes("https://github.com/blessedshoh/backtestlab"), name);
    const prose = text.replace(/<style[\s\S]*?<\/style>/g, "");
    assert.doesNotMatch(prose, /\b(profitable|proven|proves|it works|strategy works)\b/i, name);
  }
  assert.match(methodology, /03_backtest_and_traps\.ipynb/);
  assert.doesNotMatch(methodology, /@[a-z0-9-]+\.[a-z]{2,}/i); // no email address
});

test("the limits page names each limit the brief lists", () => {
  for (const phrase of ["constant-maturity", "roll", "bid-ask", "20-year", "30-year", "lastDay", "per browser", "bound luck"]) {
    assert.ok(limits.includes(phrase), phrase);
  }
});

test("the privacy section names every counted action, page views and the request logs", () => {
  const privacy = methodology.slice(methodology.indexOf('<h2 id="privacy">'), methodology.indexOf('<h2 id="reproduce">'));
  for (const event of EVENTS) assert.ok(privacy.includes(`<code>${event}</code>`), event);
  assert.match(privacy, /Page views are counted per page, with the host of the page you came from/);
  assert.match(privacy, /request logs/);
});
