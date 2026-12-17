// The number formats the results use: worked by hand, not read back from the code.
import assert from "node:assert/strict";
import { test } from "node:test";

import { pValue, ratio } from "../src/lib/format.ts";

const MINUS = "\u2212";

test("ratio rounds to one digit and writes a true minus sign", () => {
  assert.equal(ratio(0.94), "0.9");
  assert.equal(ratio(0.96), "1.0");
  assert.equal(ratio(-0.24), `${MINUS}0.2`);
  assert.equal(ratio(1.234, 2), "1.23");
});

test("ratio never shows a minus zero", () => {
  assert.equal(ratio(-0.04), "0.0");
  assert.equal(ratio(-0), "0.0");
});

test("ratio is n/a where the library returned none", () => {
  for (const missing of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(ratio(missing), "n/a");
});

test("pValue shows two digits, and < 0.01 below what two digits can show", () => {
  assert.equal(pValue(0.384), "0.38");
  assert.equal(pValue(0.01), "0.01");
  assert.equal(pValue(0.0099), "< 0.01");
  assert.equal(pValue(0), "< 0.01");
  assert.equal(pValue(1), "1.00");
  assert.equal(pValue(null), "n/a");
  assert.equal(pValue(Number.NaN), "n/a");
});
