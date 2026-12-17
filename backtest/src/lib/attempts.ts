// The visitor's attempts, kept in this browser only (Decision 5). Each run goes out with a
// count of the earlier distinct tries and their in-sample Sharpes, nothing else: no cookies,
// no identifiers. Every function takes the Storage to use, so tests inject one, and none of
// them throws: a missing, full or corrupt store reads as "no earlier attempts".
//
// On disk, under STORAGE_KEY:
//   {"runs": [[key, insampleSharpe | null], ...], "evicted": n}
// runs in insertion order (oldest first), at most MAX_RUNS; evicted counts the runs dropped
// to keep it there. A Sharpe that was nan is stored as null: the try counts, its Sharpe doesn't.

import { onSlider, sortTenors, type LabState } from "./state.ts";

export const STORAGE_KEY = "backtest.attempts.v1";
const PROBE_KEY = "backtest.attempts.probe";

/** The most runs kept; the oldest is evicted past it. */
export const MAX_RUNS = 1000;
/** The service's caps: the attempt count, the Sharpes sent, and each Sharpe's size. */
export const MAX_COUNT = 1_000_000;
export const MAX_SHARPES = 1000;
export const MAX_ABS_SHARPE = 100;

/** Just what the module uses of the browser's Storage. */
export type AttemptStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type Run = [key: string, sharpe: number | null];
interface Stored {
  runs: Run[];
  evicted: number;
}

const EMPTY = (): Stored => ({ runs: [], evicted: 0 });

/** The browser's localStorage, or null where there is none or it may not be touched. */
export function browserStorage(): AttemptStore | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null; // Some browsers throw a SecurityError just for looking.
  }
}

/**
 * What makes one attempt: the service's canonical formula (check's `formula` field, so
 * spacing makes no new attempt), the maturities in maturity order, hedge, cost, delay, split.
 */
export function keyOf(canonicalFormula: string, state: Pick<LabState, "tenors" | "hedge" | "costBp" | "delay" | "split">): string {
  // The cost on the slider's grid, so 0.30000000000000004 and 0.3 are one attempt.
  const cost = onSlider(state.costBp) ?? state.costBp;
  return JSON.stringify([canonicalFormula, sortTenors(state.tenors), state.hedge, cost, state.delay, state.split]);
}

function usable(store: unknown): store is AttemptStore {
  if (typeof store !== "object" || store === null) return false;
  const s = store as Record<string, unknown>;
  return typeof s.getItem === "function" && typeof s.setItem === "function" && typeof s.removeItem === "function";
}

function isRun(value: unknown): value is Run {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    (value[1] === null || (typeof value[1] === "number" && Number.isFinite(value[1])))
  );
}

/** The stored runs (none yet is an empty list), "unreadable" when the store refuses, or "junk". */
function load(store: unknown): Stored | "unreadable" | "junk" {
  if (!usable(store)) return "unreadable";
  let text: string | null;
  try {
    text = store.getItem(STORAGE_KEY);
  } catch {
    return "unreadable";
  }
  if (text === null) return EMPTY();
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "junk";
    const { runs, evicted } = raw as Record<string, unknown>;
    if (!Array.isArray(runs) || !runs.every(isRun)) return "junk";
    if (typeof evicted !== "number" || !Number.isSafeInteger(evicted) || evicted < 0) return "junk";
    return { runs: runs as Run[], evicted };
  } catch {
    return "junk";
  }
}

function save(store: AttemptStore, stored: Stored): boolean {
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(stored));
    return true;
  } catch {
    return false; // Full, or private mode.
  }
}

/**
 * "ok" when the store can be read, holds nothing or a well-formed list, and takes a write;
 * "unavailable" otherwise (no localStorage, reads or writes refused, junk in the key). When
 * it is "unavailable", runs go out with a count of 0 and the lab should say so.
 */
export function status(store: unknown): "ok" | "unavailable" {
  if (typeof load(store) === "string") return "unavailable";
  try {
    const s = store as AttemptStore;
    s.setItem(PROBE_KEY, "1");
    s.removeItem(PROBE_KEY);
    return "ok";
  } catch {
    return "unavailable";
  }
}

/**
 * The attempts a run of `key` sends: the earlier tries, not this one.
 * count = evicted + the distinct stored keys other than `key`, capped at MAX_COUNT;
 * sharpes = the finite in-sample Sharpes of those keys (each key's first), oldest first, the
 * most recent MAX_SHARPES. A Sharpe beyond the service's +/-100 is not sent but still counts.
 */
export function earlier(store: unknown, key: string): { count: number; sharpes: number[] } {
  const stored = load(store);
  if (typeof stored === "string") return { count: 0, sharpes: [] };
  const seen = new Set<string>([key]);
  const sharpes: number[] = [];
  let others = 0;
  for (const [k, sharpe] of stored.runs) {
    if (seen.has(k)) continue;
    seen.add(k);
    others += 1;
    if (sharpe !== null && Math.abs(sharpe) <= MAX_ABS_SHARPE) sharpes.push(sharpe);
  }
  return { count: Math.min(stored.evicted + others, MAX_COUNT), sharpes: sharpes.slice(-MAX_SHARPES) };
}

/**
 * After a successful run: store `key` with its in-sample Sharpe (null for nan or none) if it
 * is new. Past MAX_RUNS the oldest are evicted and counted. A store holding junk is replaced
 * (a reset); one that can't be read is left alone. Returns whether the store now holds `key`.
 */
export function record(store: unknown, key: string, sharpe: number | null): boolean {
  const loaded = load(store);
  if (loaded === "unreadable" || !usable(store)) return false;
  const stored = loaded === "junk" ? EMPTY() : loaded;
  if (stored.runs.some(([k]) => k === key)) return true;
  const value = typeof sharpe === "number" && Number.isFinite(sharpe) ? sharpe : null;
  const runs: Run[] = [...stored.runs, [key, value]];
  const excess = Math.max(0, runs.length - MAX_RUNS);
  return save(store, { runs: runs.slice(excess), evicted: Math.min(stored.evicted + excess, MAX_COUNT) });
}

/**
 * "Clear my attempts": empties the store. The lab asks first, saying the deflated Sharpe will
 * then count fewer tries than were really made. Returns whether it worked.
 */
export function clear(store: unknown): boolean {
  if (!usable(store)) return false;
  try {
    store.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Run one attempt and record it (Decision 5): the earlier tries are read **before** the call,
 * so this attempt is not counted against itself, and the attempt is recorded only once the
 * call has answered with a result. A call that throws, is aborted or answers with no result
 * records nothing. Returns the call's result, or null.
 */
export async function attempt<T>(
  store: unknown,
  key: string,
  call: (earlierTries: { count: number; sharpes: number[] }) => Promise<T | null>,
  sharpeOf: (result: T) => number | null,
): Promise<T | null> {
  const before = earlier(store, key);
  const result = await call(before);
  if (result !== null) record(store, key, sharpeOf(result));
  return result;
}
