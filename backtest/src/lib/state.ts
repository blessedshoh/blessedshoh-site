// The lab's state lives in the page address, so a strategy can be shared as a link that holds
// only the formula and the settings. Nothing read from an address is trusted: each part is
// checked on its own, a bad one falls back to DEFAULTS, and decode names what it dropped.
//
// The format is stable (the guide's "Try it" links are built with encode):
//   ?f=<formula>&t=<tenor labels, comma-separated>&h=<hedge>&c=<cost, bp>&d=<delay>&s=<split>
// for example ?f=-delta%28yield%2C+60%29&t=10+Yr&h=none&c=0.5&d=1&s=2010-01-01
// Any key may be missing (it takes the default, silently); unknown keys are ignored. The
// guide's links add from=guide (FROM_GUIDE), which decode ignores like any unknown key: it
// only tells the lab to count a guide try instead of an opened link.

/** The universe, in maturity order: the only tenor labels the service accepts. */
export const TENORS = ["3 Mo", "6 Mo", "1 Yr", "2 Yr", "3 Yr", "5 Yr", "7 Yr", "10 Yr"] as const;
export type Tenor = (typeof TENORS)[number];

export const HEDGES = ["none", "parallel", "parallel_slope"] as const;
export type Hedge = (typeof HEDGES)[number];

/** The fewest selected maturities each hedge can be fitted on (the library's rule). */
export const HEDGE_MIN_TENORS: Readonly<Record<Hedge, number>> = { none: 1, parallel: 2, parallel_slope: 3 };

/** The service's formula limit, in characters (Unicode code points, as Python counts them). */
export const MAX_FORMULA_CHARS = 500;

/** The cost slider: 0 to 5 bp in steps of 0.1. A cost the slider can't show is dropped. */
export const COST_MIN = 0;
export const COST_MAX = 5;
export const COST_STEP = 0.1;

/** The first stored day of the history. A split must fall after it, so in-sample has days. */
export const FIRST_DAY = "1990-01-02";

/** Unknown maturities in a link named one by one; the rest are counted in one sentence. */
export const MAX_NAMED_DROPS = 3;

export interface LabState {
  formula: string;
  tenors: Tenor[];
  hedge: Hedge;
  costBp: number;
  delay: 0 | 1;
  split: string;
}

/**
 * The trend-10y example, at 0.5 bp, delay 1 and the 2010 split. Frozen, tenors included:
 * take a working copy with defaults().
 */
export const DEFAULTS: Readonly<Omit<LabState, "tenors"> & { tenors: readonly Tenor[] }> = Object.freeze({
  formula: "-delta(yield, 60)",
  tenors: Object.freeze(["10 Yr"] as Tenor[]),
  hedge: "none",
  costBp: 0.5,
  delay: 1,
  split: "2010-01-01",
});

/** A fresh, mutable copy of DEFAULTS. */
export function defaults(): LabState {
  return { ...DEFAULTS, tenors: [...DEFAULTS.tenors] };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real calendar day written YYYY-MM-DD. */
export function isIsoDay(text: unknown): text is string {
  if (typeof text !== "string" || !ISO_DAY.test(text)) return false;
  const [y, m, d] = text.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

const isTenor = (label: string): label is Tenor => (TENORS as readonly string[]).includes(label);
const isHedge = (text: string): text is Hedge => (HEDGES as readonly string[]).includes(text);

/** The labels once each, in maturity order. */
export function sortTenors(tenors: readonly string[]): Tenor[] {
  return TENORS.filter((t) => tenors.includes(t));
}

/** Whether `hedge` can be fitted on the selected maturities, and if not, why, in words. */
export function hedgeAllowed(tenors: readonly string[], hedge: string): { ok: boolean; reason: string } {
  if (!isHedge(hedge)) return { ok: false, reason: `There is no hedge called "${shown(hedge)}".` };
  const needed = HEDGE_MIN_TENORS[hedge];
  const selected = sortTenors(tenors).length;
  if (selected >= needed) return { ok: true, reason: "" };
  const name = hedge === "parallel" ? "A parallel hedge" : "A parallel-and-slope hedge";
  return { ok: false, reason: `${name} needs at least ${needed} maturities; ${selected} ${selected === 1 ? "is" : "are"} selected.` };
}

/** The cost as the slider would show it, or null if the slider can't (off-step, out of range). */
/** The cost on the slider's 0.1 grid (float noise removed), or null if the slider can't show it. */
export function onSlider(cost: number): number | null {
  if (!Number.isFinite(cost) || cost < COST_MIN || cost > COST_MAX) return null;
  const steps = Math.round(cost / COST_STEP);
  if (Math.abs(cost / COST_STEP - steps) > 1e-6) return null;
  return Number((steps * COST_STEP).toFixed(1));
}

/** The key and value the guide's "Try it" links carry; see fromGuide. */
export const FROM_GUIDE = "from=guide";

/** Whether a page address's query (without "?") came from a guide "Try it" link. Never throws. */
export function fromGuide(query: string | null | undefined): boolean {
  try {
    return new URLSearchParams(typeof query === "string" ? query : "").get("from") === "guide";
  } catch {
    return false;
  }
}

/**
 * The split, moved back to `lastDay` if it falls after it. Before the lab knows the last
 * stored day it accepts a split up to today's date; once a check or run answers with
 * `lastDay`, a later split would leave the out-of-sample period empty. Unchanged when
 * `lastDay` is not a real day.
 */
export function clampSplit(split: string, lastDay: string | null | undefined): string {
  return isIsoDay(lastDay) && split > lastDay ? lastDay : split;
}

/**
 * The state as a query string (no leading "?"), keys always f, t, h, c, d, s in that order.
 * Pure. The cost is written on the slider's 0.1 grid when it is on it, so float noise from
 * slider arithmetic (0.30000000000000004) never reaches a link.
 */
export function encode(state: LabState): string {
  const cost = onSlider(state.costBp);
  return new URLSearchParams([
    ["f", state.formula],
    ["t", state.tenors.join(",")],
    ["h", state.hedge],
    ["c", String(cost ?? state.costBp)],
    ["d", String(state.delay)],
    ["s", state.split],
  ]).toString();
}

/** A value from a link, short enough to show back to the visitor. */
function shown(text: string): string {
  const chars = [...text];
  return chars.length > 24 ? chars.slice(0, 24).join("") + "…" : text;
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * The state a link describes, and a sentence for each part that was dropped.
 *
 * Each part is checked on its own and, if bad, replaced by the default and named:
 * - f: not empty and at most 500 characters;
 * - t: each label one of TENORS (unknown labels are dropped one by one; none left means the
 *   default); duplicates are merged and the order is the universe's;
 * - h: a known hedge the final selection supports;
 * - c: 0 to 5 on the slider's 0.1 grid;
 * - d: exactly "0" or "1";
 * - s: a real day after FIRST_DAY and no later than `lastDay` (the last stored day when the
 *   lab knows it; today's UTC date otherwise).
 * Missing keys take the default without a note. Never throws; pure when `lastDay` is given.
 */
export function decode(query: string | null | undefined, options: { lastDay?: string } = {}): { state: LabState; dropped: string[] } {
  const dropped: string[] = [];
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(typeof query === "string" ? query : "");
  } catch {
    params = new URLSearchParams();
  }
  const get = (key: string): string | null => {
    try {
      return params.get(key);
    } catch {
      return null;
    }
  };

  let formula = DEFAULTS.formula;
  const f = get("f");
  if (f !== null) {
    const length = [...f].length;
    if (f.trim() === "") dropped.push("The formula was empty; the example formula is loaded instead.");
    else if (length > MAX_FORMULA_CHARS)
      dropped.push(`The formula was ${length.toLocaleString("en-US")} characters, over the limit of ${MAX_FORMULA_CHARS}; the example formula is loaded instead.`);
    else formula = f;
  }

  let tenors: Tenor[] = [...DEFAULTS.tenors];
  const t = get("t");
  if (t !== null) {
    const labels = t.split(",").map((label) => label.trim());
    const kept = sortTenors(labels);
    if (kept.length > 0) {
      tenors = kept;
      const unknown = [...new Set(labels)].filter((label) => label !== "" && !isTenor(label));
      for (const label of unknown.slice(0, MAX_NAMED_DROPS)) dropped.push(`The maturity "${shown(label)}" is not one of the lab's eight; it was dropped.`);
      if (unknown.length > MAX_NAMED_DROPS) dropped.push(`${unknown.length - MAX_NAMED_DROPS} more unknown maturities were dropped.`);
    } else if (labels.every((label) => label === "")) {
      dropped.push("No maturity was selected; the 10-year is selected instead.");
    } else {
      dropped.push(`The maturities "${shown(t)}" are not among the lab's eight; the 10-year is selected instead.`);
    }
  }

  let hedge: Hedge = DEFAULTS.hedge;
  const h = get("h");
  if (h !== null) {
    const allowed = hedgeAllowed(tenors, h);
    if (allowed.ok) hedge = h as Hedge;
    else dropped.push(`${allowed.reason} No hedge is used instead.`);
  }

  let costBp = DEFAULTS.costBp;
  const c = get("c");
  if (c !== null) {
    const cost = c.trim() === "" ? null : onSlider(Number(c));
    if (cost === null) dropped.push(`The cost "${shown(c)}" bp is not on the slider (0 to 5 bp in steps of 0.1); ${DEFAULTS.costBp} bp is used instead.`);
    else costBp = cost;
  }

  let delay: 0 | 1 = DEFAULTS.delay;
  const d = get("d");
  if (d !== null) {
    if (d === "0" || d === "1") delay = Number(d) as 0 | 1;
    else dropped.push(`The delay "${shown(d)}" is not 0 or 1 day; ${DEFAULTS.delay} is used instead.`);
  }

  let split = DEFAULTS.split;
  const s = get("s");
  if (s !== null) {
    const last = isIsoDay(options.lastDay) ? options.lastDay : todayUtc();
    // After the first day, so the in-sample period has at least one day in it.
    if (isIsoDay(s) && s > FIRST_DAY && s <= last) split = s;
    else dropped.push(`The split "${shown(s)}" is not a day inside the data (after ${FIRST_DAY}, up to ${last}); ${DEFAULTS.split} is used instead.`);
  }

  return { state: { formula, tenors, hedge, costBp, delay, split }, dropped };
}
