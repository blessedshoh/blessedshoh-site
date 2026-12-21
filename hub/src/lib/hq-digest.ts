// HQ's daily digest: one function decides what is due, overdue or waiting, and both the
// Today page and the 08:00 (Shanghai) email show it. The email carries titles only as far
// as the owner's own inbox; every link points back into /admin, which needs the sign-in.

import { OPEN_STATUSES, addDays, countdown, daysBetween, followUpState, formatDay, type ContactState } from "./hq.ts";
import { firms } from "./hq-track.ts";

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
  /** False for entries the Today page lists but the email leaves out (not a milestone day). */
  inEmail: boolean;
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
  sunday: boolean;
  /** Open deadlines from today to a week ahead, for the subject line. */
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

const DEADLINE_MILESTONES = new Set([14, 7, 3, 1]);
const LETTER_MILESTONES = new Set([14, 5]);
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
  const entry = (r: Row, note: string, inEmail: boolean): DigestEntry => ({
    id: r.id, title: r.title, organization: r.organization, href: itemHref(r.id), day: r.deadline, note, priority: r.priority, inEmail,
  });
  const outOfDateBefore = addDays(today, -OUT_OF_DATE_DAYS);
  const outOfDate = rows.filter((r) => r.deadline! < outOfDateBefore).map((r) => entry(r, countdown(today, r.deadline!), false));
  const overdue = rows.filter((r) => r.deadline! < today && r.deadline! >= outOfDateBefore).map((r) => entry(r, countdown(today, r.deadline!), r.priority === "high"));
  const dueToday = rows.filter((r) => r.deadline === today).map((r) => entry(r, "today", true));
  const comingUp = rows
    .filter((r) => r.deadline! > today)
    .map((r) => {
      const n = daysBetween(today, r.deadline!);
      return entry(r, `${countdown(today, r.deadline!)} · ${formatDay(r.deadline!, true)}`, DEADLINE_MILESTONES.has(n));
    });

  const followUps: DigestEntry[] = [];
  const goneQuiet: DigestEntry[] = [];
  for (const c of contacts.results as unknown as (Row & ContactState)[]) {
    const state = followUpState(c, today);
    const base = { id: c.id, title: c.title, organization: c.organization, href: itemHref(c.id), day: c.follow_up, priority: c.priority };
    if (state === "due") followUps.push({ ...base, note: `follow-up ${countdown(today, c.follow_up!)}`, inEmail: true });
    if (state === "quiet") goneQuiet.push({ ...base, note: "followed up once, no answer", inEmail: false });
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
      inEmail: n < 0 || LETTER_MILESTONES.has(n),
    };
  });

  const testsWaiting = (tests.results as unknown as (Row & { since: string })[]).map((r) => ({
    ...entry(r, `test invited, waiting since ${formatDay(r.since, true)}`, true),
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
      inEmail: true,
    }));

  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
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
    sunday: weekday === 0,
    dueThisWeek: rows.filter((r) => r.deadline! >= today && r.deadline! <= weekAhead).length,
  };
}

/** How many things need the owner: overdue by up to 30 days, due within a week, and follow-ups due. */
export const needsYou = (d: Digest): number => d.overdue.length + d.dueThisWeek + d.followUps.length;

/** Nothing for the email: no entry it would include, nothing overdue, and not Sunday. */
export function isEmpty(d: Digest): boolean {
  if (d.sunday || d.overdue.length > 0) return false;
  return SECTIONS.every(([key]) => d[key].every((e) => !e.inEmail));
}

export function digestSubject(d: Digest): string {
  const parts = [d.overdue.length > 0 && `${d.overdue.length} overdue`, d.dueThisWeek > 0 && `${d.dueThisWeek} due this week`].filter(Boolean);
  return `HQ · ${formatDay(d.today, true)} · ${parts.length > 0 ? parts.join(", ") : d.sunday ? "weekly review" : "nothing urgent"}`;
}

/** The email's sections: entries it includes, plus a count of overdue items left out. */
function emailSections(d: Digest) {
  return SECTIONS.map(([key, label]) => {
    const shown = d[key].filter((e) => e.inEmail);
    const more = key === "overdue" ? d.overdue.length - shown.length : 0;
    return { label, shown, more };
  }).filter((s) => s.shown.length > 0 || s.more > 0);
}

export function digestText(d: Digest, base: string): string {
  const out: string[] = [`HQ for ${formatDay(d.today)}`, ""];
  for (const s of emailSections(d)) {
    out.push(s.label.toUpperCase());
    for (const e of s.shown) out.push(`- ${e.title}${e.organization ? ` (${e.organization})` : ""}: ${e.note}\n  ${base}${e.href}`);
    if (s.more > 0) out.push(`- and ${s.more} more overdue: ${base}/admin/hq/today`);
    out.push("");
  }
  if (d.sunday) out.push("Weekly review: open the board and move anything that has changed.", `${base}/admin/hq/board`, "");
  out.push(`Everything: ${base}/admin/hq/today`);
  return out.join("\n");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function digestHtml(d: Digest, base: string): string {
  const parts: string[] = [`<div style="font:15px/1.5 -apple-system,Segoe UI,sans-serif;color:#1d1d1f;max-width:640px">`, `<h1 style="font-size:19px;margin:0 0 16px">HQ for ${esc(formatDay(d.today))}</h1>`];
  for (const s of emailSections(d)) {
    parts.push(`<h2 style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6e6e73;margin:20px 0 6px">${esc(s.label)}</h2><ul style="margin:0;padding-left:18px">`);
    for (const e of s.shown) {
      parts.push(
        `<li style="margin:4px 0"><a href="${esc(base + e.href)}" style="color:#1d1d1f">${esc(e.title)}</a>${e.organization ? ` <span style="color:#6e6e73">(${esc(e.organization)})</span>` : ""}: ${esc(e.note)}</li>`,
      );
    }
    if (s.more > 0) parts.push(`<li style="margin:4px 0"><a href="${esc(`${base}/admin/hq/today`)}">and ${s.more} more overdue</a></li>`);
    parts.push("</ul>");
  }
  if (d.sunday) parts.push(`<p style="margin-top:20px">Weekly review: <a href="${esc(`${base}/admin/hq/board`)}">open the board</a> and move anything that has changed.</p>`);
  parts.push(`<p style="margin-top:24px;color:#6e6e73;font-size:13px"><a href="${esc(`${base}/admin/hq/today`)}">Open Today in HQ</a></p></div>`);
  return parts.join("");
}

// --- sending ------------------------------------------------------------------------------

export const HQ_BASE = "https://blessedshoh.dev";
export const HQ_FROM = { name: "HQ", email: "hq@blessedshoh.dev" };

export interface DigestEnv {
  DB: D1Database;
  EMAIL?: SendEmail;
  /** The owner's inbox, a Worker secret (never in the public repo). */
  HQ_EMAIL_TO?: string;
}

/**
 * The daily email. The scheduled run claims the day first, so a retried run sends once;
 * a failed send gives the claim back. A send by hand always goes and claims nothing.
 */
export async function sendDigest(env: DigestEnv, today: string, opts: { manual: boolean }): Promise<"sent" | "empty" | "already" | "not-configured"> {
  if (!env.EMAIL || !env.HQ_EMAIL_TO) return "not-configured";
  const d = await buildDigest(env.DB, today);
  if (!opts.manual) {
    if (isEmpty(d)) return "empty";
    const entries = SECTIONS.reduce((n, [key]) => n + d[key].filter((e) => e.inEmail).length, 0);
    const claim = await env.DB.prepare("INSERT OR IGNORE INTO hq_digests (day, entries) VALUES (?, ?)").bind(today, entries).run();
    if (!claim.meta.changes) return "already";
  }
  try {
    await env.EMAIL.send({ from: HQ_FROM, to: env.HQ_EMAIL_TO, subject: digestSubject(d), text: digestText(d, HQ_BASE), html: digestHtml(d, HQ_BASE) });
  } catch (error) {
    if (!opts.manual) await env.DB.prepare("DELETE FROM hq_digests WHERE day = ?").bind(today).run();
    throw error;
  }
  return "sent";
}

export async function lastDigest(db: D1Database): Promise<{ day: string; sent_at: string } | null> {
  return db.prepare("SELECT day, sent_at FROM hq_digests ORDER BY day DESC LIMIT 1").first<{ day: string; sent_at: string }>();
}
