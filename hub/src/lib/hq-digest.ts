// What is due, overdue or waiting: the lists on HQ's Today page and in the connector's hq_today.
// The email is its own thing, in hq-email.ts.

import { OPEN_STATUSES, addDays, countdown, daysBetween, followUpState, formatDay, type ContactState } from "./hq.ts";
import { firms } from "./hq-track.ts";

export const HQ_BASE = "https://blessedshoh.dev";

export interface DigestEntry {
  /** The HQ item, when the entry is one (a firm or a letter row is not). */
  id: number | null;
  title: string;
  organization: string;
  /** A path inside the hub, e.g. /admin/hq/items/12. */
  href: string;
  day: string | null;
  note: string;
  priority: string;
}

export interface Digest {
  today: string;
  overdue: DigestEntry[];
  dueToday: DigestEntry[];
  comingUp: DigestEntry[];
  followUps: DigestEntry[];
  goneQuiet: DigestEntry[];
  /** Overdue by more than 30 days: probably done or dropped, just never updated. */
  outOfDate: DigestEntry[];
  letters: DigestEntry[];
  testsWaiting: DigestEntry[];
  lastSlots: DigestEntry[];
  /** Open deadlines from today to a week ahead. */
  dueThisWeek: number;
}

export const SECTIONS = [
  ["overdue", "Overdue"],
  ["dueToday", "Due today"],
  ["comingUp", "Coming up"],
  ["followUps", "Follow up"],
  ["letters", "Recommendation letters"],
  ["testsWaiting", "Tests waiting"],
  ["lastSlots", "Last application slots"],
  ["goneQuiet", "Gone quiet"],
  ["outOfDate", "Probably out of date"],
] as const;

const LETTER_WINDOW = 14;
const TEST_WAIT_DAYS = 2;
const OUT_OF_DATE_DAYS = 30;
const OPEN = OPEN_STATUSES.map((s) => `'${s}'`).join(", ");
const PRIORITY_ORDER = "CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END";

interface Row {
  id: number;
  title: string;
  organization: string;
  priority: string;
  deadline: string | null;
}

const itemHref = (id: number) => `/admin/hq/items/${id}`;

export async function buildDigest(db: D1Database, today: string): Promise<Digest> {
  const fortnight = addDays(today, 14);
  const [dated, contacts, letters, tests] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT id, title, organization, priority, deadline FROM hq_items
         WHERE type != 'contact' AND status IN (${OPEN}) AND deadline IS NOT NULL AND deadline <= ?
         ORDER BY deadline, ${PRIORITY_ORDER}, title`,
      )
      .bind(fortnight),
    db.prepare(
      `SELECT i.id, i.title, i.organization, i.priority, c.stage, c.follow_up, c.follow_ups_sent FROM hq_contacts c
       JOIN hq_items i ON i.id = c.item_id WHERE c.stage IN ('sent', 'replied') AND c.follow_up IS NOT NULL ORDER BY c.follow_up, i.title`,
    ),
    db
      .prepare(
        `SELECT l.referee_id, r.title AS referee, a.title AS app, a.priority, COALESCE(l.due, a.deadline) AS due FROM hq_letters l
         JOIN hq_items r ON r.id = l.referee_id JOIN hq_items a ON a.id = l.app_id
         WHERE l.status NOT IN ('submitted', 'declined') AND COALESCE(l.due, a.deadline) <= ? ORDER BY due, a.title`,
      )
      .bind(addDays(today, LETTER_WINDOW)),
    db
      .prepare(
        `SELECT id, title, organization, priority, deadline, date(updated_at) AS since FROM hq_items
         WHERE type = 'application' AND status = 'test' AND date(updated_at) <= ? ORDER BY updated_at`,
      )
      .bind(addDays(today, -TEST_WAIT_DAYS)),
  ]);

  const rows = dated.results as unknown as Row[];
  const entry = (r: Row, note: string): DigestEntry => ({
    id: r.id, title: r.title, organization: r.organization, href: itemHref(r.id), day: r.deadline, note, priority: r.priority,
  });
  const outOfDateBefore = addDays(today, -OUT_OF_DATE_DAYS);
  const outOfDate = rows.filter((r) => r.deadline! < outOfDateBefore).map((r) => entry(r, countdown(today, r.deadline!)));
  const overdue = rows.filter((r) => r.deadline! < today && r.deadline! >= outOfDateBefore).map((r) => entry(r, countdown(today, r.deadline!)));
  const dueToday = rows.filter((r) => r.deadline === today).map((r) => entry(r, "today"));
  const comingUp = rows
    .filter((r) => r.deadline! > today)
    .map((r) => entry(r, `${countdown(today, r.deadline!)} · ${formatDay(r.deadline!, true)}`));

  const followUps: DigestEntry[] = [];
  const goneQuiet: DigestEntry[] = [];
  for (const c of contacts.results as unknown as (Row & ContactState)[]) {
    const state = followUpState(c, today);
    const base = { id: c.id, title: c.title, organization: c.organization, href: itemHref(c.id), day: c.follow_up, priority: c.priority };
    if (state === "due") followUps.push({ ...base, note: `follow-up ${countdown(today, c.follow_up!)}` });
    if (state === "quiet") goneQuiet.push({ ...base, note: "followed up once, no answer" });
  }

  const letterEntries = (letters.results as unknown as { referee_id: number; referee: string; app: string; priority: string; due: string }[]).map((l) => {
    const n = daysBetween(today, l.due);
    return {
      id: null,
      title: `${l.referee} for ${l.app}`,
      organization: "",
      href: "/admin/hq/referees",
      day: l.due,
      note: n < 0 ? `letter overdue (${countdown(today, l.due)})` : `letter due ${countdown(today, l.due)}`,
      priority: l.priority,
    };
  });

  const testsWaiting = (tests.results as unknown as (Row & { since: string })[]).map((r) => ({
    ...entry(r, `test invited, waiting since ${formatDay(r.since, true)}`),
    day: r.since,
  }));

  const lastSlots = (await firms(db))
    .filter((f) => f.flag === "last" && f.open > 0)
    .map((f) => ({
      id: null,
      title: f.name,
      organization: "",
      href: "/admin/hq/firms",
      day: null,
      note: `1 application left of ${f.app_limit}, ${f.open} being prepared`,
      priority: "high",
    }));

  const weekAhead = addDays(today, 7);
  return {
    today,
    overdue,
    dueToday,
    comingUp,
    followUps,
    goneQuiet,
    outOfDate,
    letters: letterEntries,
    testsWaiting,
    lastSlots,
    dueThisWeek: rows.filter((r) => r.deadline! >= today && r.deadline! <= weekAhead).length,
  };
}

/** How many things need the owner: overdue by up to 30 days, due within a week, and follow-ups due. */
export const needsYou = (d: Digest): number => d.overdue.length + d.dueThisWeek + d.followUps.length;
