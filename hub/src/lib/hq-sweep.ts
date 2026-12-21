// The scheduled email sweep: which stretch of mail it reads next, and how far it has got.
// The sweep itself is a Claude scheduled task; its prompt is docs/hq-sweep.md.

import { daysBetween, shanghaiDay } from "./hq.ts";
import { Invalid } from "./validate.ts";

/** Who the sweep's changes are recorded under; see viaOf in hq-history.ts. */
export const SWEEP_WHO = "claude-sweep";
/** After this many days without a sweep, HQ says so. */
export const QUIET_DAYS = 10;

const DAY = 86_400;
const FIRST_DAYS = 30;
const WINDOW_DAYS = 14;

/** The time up to which mail has been read, in seconds since 1970; null before the first sweep. */
export async function sweptTo(db: D1Database): Promise<number | null> {
  const row = await db.prepare("SELECT CAST(value AS INTEGER) AS at FROM hq_state WHERE key = 'swept_to'").first<{ at: number }>();
  return row?.at ?? null;
}

export interface SweepWindow {
  from: number;
  upTo: number;
  /** More mail is waiting after this window. */
  behind: boolean;
}

/** What to read next. A long gap is caught up in windows, so no mail is skipped. */
export async function sweepWindow(db: D1Database, now = Date.now()): Promise<SweepWindow> {
  const present = Math.floor(now / 1000);
  const from = (await sweptTo(db)) ?? present - FIRST_DAYS * DAY;
  const upTo = Math.min(present, from + WINDOW_DAYS * DAY);
  return { from, upTo, behind: upTo < present };
}

/** Marks mail as read up to `upTo`, a time inside the current window. The mark never moves back. `behind`: more than the time a sweep takes is still unread. */
export async function finishSweep(db: D1Database, upTo: number, now = Date.now()): Promise<{ behind: boolean }> {
  const w = await sweepWindow(db, now);
  if (!Number.isInteger(upTo) || upTo < w.from || upTo > w.upTo) throw new Invalid("That is not the up_to number hq_sweep_start gave. Call hq_sweep_start again and use its number.");
  await db
    .prepare(
      `INSERT INTO hq_state (key, value) VALUES ('swept_to', ?)
       ON CONFLICT (key) DO UPDATE SET value = MAX(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER))`,
    )
    .bind(String(upTo))
    .run();
  return { behind: upTo < Math.floor(now / 1000) - 3600 };
}

/** Days since the mail HQ has read up to, or null before the first sweep. */
export async function sweepAge(db: D1Database, today: string): Promise<number | null> {
  const at = await sweptTo(db);
  return at === null ? null : Math.max(0, daysBetween(shanghaiDay(new Date(at * 1000).toISOString().slice(0, 19)), today));
}
