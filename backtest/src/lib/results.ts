// The run answer as the lab draws it. Every statistic comes from backtestlab through the API;
// this module computes none. It only checks the answer's shape (so a malformed answer shows a
// sentence instead of breaking the page), cumulates the daily P/L for the chart, and moves the
// out-of-sample bootstrap band, which the library starts at zero on the split, up to where the
// real cumulative P/L stood at the split.

/** What the visitor reads when an answer is not the shape the lab expects. */
export const READ_MESSAGE = "The lab's server sent an answer the lab could not read. Try again in a few seconds.";

/** A number the library may have left undefined (nan and inf arrive as null). */
export type Num = number | null;

export interface PeriodMetrics {
  annualPnl: Num;
  annualVol: Num;
  sharpe: Num;
  maxDrawdown: Num;
  maxDrawdownDays: Num;
  turnover: Num;
  /** One per selected maturity, in maturity order. */
  avgAbsDv01: Num[];
  pnlByYear: [number, Num][];
  /** carry_roll, rates, funding and costs, with pnl = carry_roll + rates - funding - costs. */
  parts: [string, Num][];
}

export interface Percentiles {
  p5: Num;
  p50: Num;
  p95: Num;
}

export interface Bootstrap {
  nPaths: Num;
  meanBlock: Num;
  sharpe: Percentiles;
  annualPnl: Percentiles;
  maxDrawdown: Percentiles;
  /** The last stored day of each month, one per band row. */
  bandDays: string[];
  /** The 5th, 50th and 95th percentiles of the period's cumulative P/L, from zero at its start. */
  band: [Num, Num, Num][];
  reason: string;
}

export interface Random {
  nShifts: Num;
  shareInSample: Num;
  shareOutOfSample: Num;
  reason: string;
}

export interface Deflated {
  trials: Num;
  sharpe: Num;
  benchmark: Num;
  excessSharpe: Num;
  probability: Num;
  pValue: Num;
  deflated: boolean;
  reason: string;
}

export interface SensitivityLine {
  ordinal: number;
  base: Num;
  isWindow: boolean;
  values: Num[];
  /** In-sample Sharpes, one per value. */
  sharpes: Num[];
  reason: string;
}

export interface Verdict {
  label: string;
  reasons: string[];
  sentence: string;
}

/**
 * The reasons to list under the verdict's sentence, as the library wrote them. A verdict with
 * one reason whose sentence already contains it lists none, so the reason is not shown twice;
 * otherwise every reason is listed, reworded never.
 */
export function verdictReasons(verdict: Verdict): string[] {
  if (verdict.reasons.length === 1 && verdict.sentence.includes(verdict.reasons[0])) return [];
  return verdict.reasons;
}

type Periods<T> = { inSample: T; outOfSample: T; full: T };

/** The run route's answer, as far as the lab reads it. */
export interface RunReport {
  formula: string;
  words: string;
  lastDay: string;
  split: string;
  days: string[];
  /** The day's P/L in $; null on warm-up days and the last day. */
  pnl: Num[];
  metrics: Periods<PeriodMetrics>;
  bootstrap: Periods<Bootstrap>;
  random: Random;
  deflated: Deflated;
  sensitivity: { lines: SensitivityLine[] };
  verdict: Verdict;
}

export interface CheckOk {
  formula: string;
  words: string;
  numbers: unknown[];
  lastDay: string;
}

export interface CheckProblem {
  error: { message: string; position: number | null; suggestion: string | null; name: string | null };
  lastDay: string;
}

export type Check = CheckOk | CheckProblem;

/** The latest check of the formula `source`: the service's answer, or a sentence when the call failed. */
export type Checked = { source: string; check: Check } | { source: string; problem: string };

// ----- shape checks ---------------------------------------------------------------------

type Guard = (value: unknown) => boolean;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isString: Guard = (v) => typeof v === "string";
const isNum: Guard = (v) => v === null || (typeof v === "number" && Number.isFinite(v));
const isBool: Guard = (v) => typeof v === "boolean";
const listOf =
  (item: Guard): Guard =>
  (v) =>
    Array.isArray(v) && v.every(item);
const tuple =
  (...items: Guard[]): Guard =>
  (v) =>
    Array.isArray(v) && v.length === items.length && items.every((g, i) => g(v[i]));
const shape =
  (fields: Record<string, Guard>): Guard =>
  (v) =>
    isObject(v) && Object.entries(fields).every(([key, g]) => g(v[key]));
const periods = (g: Guard): Guard => shape({ inSample: g, outOfSample: g, full: g });
const nullableString: Guard = (v) => v === null || typeof v === "string";
const isInteger: Guard = (v) => typeof v === "number" && Number.isInteger(v);

const isPercentiles = shape({ p5: isNum, p50: isNum, p95: isNum });

const isMetrics = shape({
  annualPnl: isNum,
  annualVol: isNum,
  sharpe: isNum,
  maxDrawdown: isNum,
  maxDrawdownDays: isNum,
  turnover: isNum,
  avgAbsDv01: listOf(isNum),
  pnlByYear: listOf(tuple(isInteger, isNum)),
  parts: listOf(tuple(isString, isNum)),
});

const isBootstrap: Guard = (v) =>
  shape({
    nPaths: isNum,
    meanBlock: isNum,
    sharpe: isPercentiles,
    annualPnl: isPercentiles,
    maxDrawdown: isPercentiles,
    bandDays: listOf(isString),
    band: listOf(tuple(isNum, isNum, isNum)),
    reason: isString,
  })(v) && (v as Bootstrap).bandDays.length === (v as Bootstrap).band.length;

const isLine: Guard = (v) =>
  shape({ ordinal: isInteger, base: isNum, isWindow: isBool, values: listOf(isNum), sharpes: listOf(isNum), reason: isString })(v) &&
  (v as SensitivityLine).values.length === (v as SensitivityLine).sharpes.length;

const isRun: Guard = (v) =>
  shape({
    formula: isString,
    words: isString,
    lastDay: isString,
    split: isString,
    days: listOf(isString),
    pnl: listOf(isNum),
    metrics: periods(isMetrics),
    bootstrap: periods(isBootstrap),
    random: shape({ nShifts: isNum, shareInSample: isNum, shareOutOfSample: isNum, reason: isString }),
    deflated: shape({
      trials: isNum,
      sharpe: isNum,
      benchmark: isNum,
      excessSharpe: isNum,
      probability: isNum,
      pValue: isNum,
      deflated: isBool,
      reason: isString,
    }),
    sensitivity: shape({ lines: listOf(isLine) }),
    verdict: shape({ label: isString, reasons: listOf(isString), sentence: isString }),
  })(v) && (v as RunReport).days.length === (v as RunReport).pnl.length;

const isCheckOk = shape({ formula: isString, words: isString, numbers: Array.isArray, lastDay: isString });
const isCheckProblem = shape({
  error: shape({ message: isString, position: (v) => v === null || isInteger(v), suggestion: nullableString, name: nullableString }),
  lastDay: isString,
});

/** The run answer if it has every part the lab reads, in the right form; else a sentence. */
export function readRun(body: unknown): { run: RunReport } | { problem: string } {
  return isRun(body) ? { run: body as RunReport } : { problem: READ_MESSAGE };
}

/** The check answer (the formula in words, or its first problem); else a sentence. */
export function readCheck(body: unknown): { check: Check } | { problem: string } {
  return isCheckOk(body) || isCheckProblem(body) ? { check: body as Check } : { problem: READ_MESSAGE };
}

// ----- the chart ------------------------------------------------------------------------

export interface Point {
  day: string;
  value: number;
}

/**
 * The cumulative P/L from the first live day: a running sum of the finite daily P/L, one point
 * per day that has one. Null days (warm-up, the last day, any day the library left undefined)
 * add nothing and draw no point.
 */
export function cumulate(days: readonly string[], pnl: readonly Num[]): Point[] {
  const points: Point[] = [];
  let total = 0;
  const n = Math.min(days.length, pnl.length);
  for (let i = 0; i < n; i++) {
    const value = pnl[i];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    total += value;
    points.push({ day: days[i], value: total });
  }
  return points;
}

/** The cumulative P/L on the last point before `split` (out of sample starts on the split); 0 if none. */
export function cumulativeBefore(points: readonly Point[], split: string): number {
  let value = 0;
  for (const p of points) {
    if (p.day >= split) break;
    value = p.value;
  }
  return value;
}

export interface BandRow {
  day: string;
  low: number;
  mid: number;
  high: number;
}

/** The band's rows moved up by `offset`, without the rows the library left undefined. */
export function bandRows(bandDays: readonly string[], band: readonly (readonly Num[])[], offset: number): BandRow[] {
  const rows: BandRow[] = [];
  const n = Math.min(bandDays.length, band.length);
  for (let i = 0; i < n; i++) {
    const [low, mid, high] = band[i];
    if (typeof low !== "number" || typeof mid !== "number" || typeof high !== "number") continue;
    rows.push({ day: bandDays[i], low: low + offset, mid: mid + offset, high: high + offset });
  }
  return rows;
}

/** The line in two: before the split, and from the split, joined at the last in-sample point. */
export function splitPoints(points: readonly Point[], split: string): { inSample: Point[]; outOfSample: Point[] } {
  const inSample = points.filter((p) => p.day < split);
  const after = points.filter((p) => p.day >= split);
  const join = inSample.length > 0 && after.length > 0 ? [inSample[inSample.length - 1]] : [];
  return { inSample, outOfSample: [...join, ...after] };
}

/** A day on a year axis: the year plus the share of it that has passed before the day. */
export function yearFraction(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  const start = Date.UTC(y, 0, 1);
  const length = (Date.UTC(y + 1, 0, 1) - start) / 86_400_000;
  return y + (Date.UTC(y, m - 1, d) - start) / 86_400_000 / length;
}

const PART_LABELS: Record<string, string> = {
  carry_roll: "Carry and roll-down",
  rates: "Rate moves",
  funding: "Funding",
  costs: "Costs",
};
/** Parts the library reports as amounts paid, which the P/L subtracts. */
const PAID = new Set(["funding", "costs"]);

/**
 * The parts as what each adds to the P/L (pnl = carry_roll + rates - funding - costs), so
 * funding and costs show with their sign turned; the values then add up to the P/L.
 */
export function contributions(parts: readonly (readonly [string, Num])[]): { name: string; label: string; value: Num }[] {
  return parts.map(([name, value]) => ({
    name,
    label: PART_LABELS[name] ?? name,
    value: value === null ? null : PAID.has(name) ? 0 - value : value,
  }));
}
