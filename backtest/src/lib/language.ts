// The formula language as the library describes it. src/data/language.json is a snapshot of
// the API's `language` route (pnpm --filter backtest language); this module only reads it, so
// the guide, the autocomplete and the hover help can never name something the parser doesn't.
import snapshot from "../data/language.json" with { type: "json" };
import { DEFAULTS, encode, FROM_GUIDE, type Hedge, type Tenor } from "./state.ts";

export interface Field {
  name: string;
  description: string;
  example: string;
  unit: string;
  lookback: string;
}

export interface Operator {
  name: string;
  args: string[];
  kind: "elementwise" | "time" | "cross";
  description: string;
  example: string;
  words: string;
  singular: string;
}

export interface Example {
  id: string;
  title: string;
  formula: string;
  tenors: string[];
  hedge: string;
  bet: string;
}

export interface TutorialStep {
  id: string;
  formula: string;
  tenors: string[];
  hedge: string;
  delay: number;
}

export interface WorkedRow {
  tenor: string;
  value: number;
  sized: number;
  held: number;
}

export interface Worked {
  day: string;
  formula: string;
  tenors: string[];
  hedge: string;
  rows: WorkedRow[];
}

export interface Limits {
  characters: number;
  nodes: number;
  window: number;
  bootstrap: number;
  random: number;
}

export const FIELDS: readonly Field[] = snapshot.fields;
export const OPERATORS: readonly Operator[] = snapshot.operators as Operator[];
export const EXAMPLES: readonly Example[] = snapshot.examples;
export const TUTORIAL: readonly TutorialStep[] = snapshot.tutorial;
export const LIMITS: Limits = snapshot.limits;
export const WORKED: Worked = snapshot.worked;

/** Every name the parser accepts: fields first, then operators, in the library's order. */
export function names(): string[] {
  return [...FIELDS.map((f) => f.name), ...OPERATORS.map((o) => o.name)];
}

export function field(name: string): Field | undefined {
  return FIELDS.find((f) => f.name === name);
}

export function operator(name: string): Operator | undefined {
  return OPERATORS.find((o) => o.name === name);
}

/**
 * What a name needs before it has a value: a field's own lookback; for an operator, the
 * window you give it when it is a time operator, and nothing otherwise.
 */
export function lookback(name: string): string {
  const f = field(name);
  if (f) return f.lookback;
  const o = operator(name);
  if (o?.kind === "time") return `the window you give it (1 to ${LIMITS.window} days)`;
  return "none";
}

/** The id of a name's entry in the reference. */
export function anchor(name: string): string {
  return "ref-" + name;
}

/** The lab address for a step: its settings at the default cost and split (delay 1 unless it says). */
export function tryLink(step: { formula: string; tenors: readonly string[]; hedge: string; delay?: number }): string {
  return (
    "/?" +
    encode({
      formula: step.formula,
      tenors: step.tenors as Tenor[],
      hedge: step.hedge as Hedge,
      costBp: DEFAULTS.costBp,
      delay: step.delay === 0 ? 0 : 1,
      split: DEFAULTS.split,
    }) +
    `&${FROM_GUIDE}`
  );
}
