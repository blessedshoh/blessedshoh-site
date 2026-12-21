// HQ's email to the owner: a summary every Sunday, and an alert 3 days and 1 day before
// something closes. At most one a day. It carries titles and status lines only, never notes
// or journal text, and every link points back into /admin, which needs the sign-in.

import { areaCards, nextDates } from "./hq-areas.ts";
import { HQ_BASE } from "./hq-digest.ts";
import { listChanges } from "./hq-history.ts";
import { QUIET_DAYS, sweepAge } from "./hq-sweep.ts";
import { DATE_LABELS, OPEN_STATUSES, addDays, ago, countdown, dayMonth } from "./hq.ts";

export interface HqEmail {
  kind: "weekly" | "alert";
  subject: string;
  text: string;
  html: string;
  /** Deadlines in the alert part. */
  alerts: number;
}

const ALERT_DAYS = [1, 3];
/** What to alert about, and how to say it. */
const CLOSES: Record<string, string> = { application: "closes", program: "closes", scholarship: "closes", deadline: "is due", exam: "is" };
const MAX_CHANGES = 20;
const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", "); // fixed lists only, never user input

export const isSunday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() === 0;

interface Line {
  text: string;
  href?: string;
}
interface Section {
  title: string;
  lines: Line[];
  /** Shown when there are no lines; without it the section is left out. */
  empty?: string;
}

async function alertLines(db: D1Database, today: string): Promise<Line[]> {
  const { results } = await db
    .prepare(
      `SELECT id, title, type, deadline FROM hq_items WHERE type IN (${list(Object.keys(CLOSES))}) AND status IN (${list(OPEN_STATUSES)})
       AND priority != 'low' AND deadline IN (${ALERT_DAYS.map(() => "?").join(", ")}) ORDER BY deadline, title`,
    )
    .bind(...ALERT_DAYS.map((n) => addDays(today, n)))
    .all<{ id: number; title: string; type: string; deadline: string }>();
  return results.map((r) => ({ text: `${r.title} ${CLOSES[r.type]} ${countdown(today, r.deadline)}`, href: `/admin/hq/items/${r.id}` }));
}

async function weeklySections(db: D1Database, today: string): Promise<Section[]> {
  const [areas, changes, next, swept] = await Promise.all([
    areaCards(db, today),
    // Sent at 00:00 UTC, so this is exactly the week since the last one.
    listChanges(db, { since: `${addDays(today, -7)} 00:00:00`, limit: 1000 }),
    nextDates(db, today),
    sweepAge(db, today),
  ]);
  const added = changes.filter((c) => c.via !== "site" && c.undone_at === null);
  const more = added.length - MAX_CHANGES;
  return [
    {
      title: "Where you stand",
      lines: areas.map((a) => ({
        text: `${a.name}: ${a.old ? "no recent status" : `${a.mood === "unset" ? "" : `${a.mood}. `}${a.status_line}`}\n  ${a.facts}`,
        href: `/admin/hq/${a.id}`,
      })),
    },
    {
      title: "Claude added this week",
      lines: [...added.slice(0, MAX_CHANGES).map((c) => ({ text: c.summary })), ...(more > 0 ? [{ text: `and ${more} more`, href: "/admin/hq/recent" }] : [])],
      empty: "Nothing new this week.",
    },
    {
      title: "Next 30 days",
      lines: next.map((e) => ({ text: `${dayMonth(e.day, today)}: ${e.title}${e.field === "deadline" ? "" : ` (${DATE_LABELS[e.field].toLowerCase()})`}`, href: `/admin/hq/items/${e.id}` })),
      empty: "Nothing in the next 30 days.",
    },
    ...(swept !== null && swept > QUIET_DAYS ? [{ title: "Email check", lines: [{ text: `Email last checked ${ago(swept)}. The sweep may have stopped.` }] }] : []),
  ];
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function asText(sections: Section[]): string {
  const out = sections.flatMap((s) => [s.title.toUpperCase(), ...(s.lines.length > 0 ? s.lines.map((l) => `- ${l.text}`) : [s.empty ?? ""]), ""]);
  return [...out, `Open HQ: ${HQ_BASE}/admin/hq`].join("\n");
}

function asHtml(sections: Section[]): string {
  const line = (l: Line) => {
    const text = esc(l.text).replace(/\n\s*/g, `<br><span style="color:#6e6e73">`) + (l.text.includes("\n") ? "</span>" : "");
    return `<li style="margin:6px 0">${l.href ? `<a href="${esc(HQ_BASE + l.href)}" style="color:#1d1d1f;text-decoration:none">${text}</a>` : text}</li>`;
  };
  const parts = sections.map(
    (s) =>
      `<h2 style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6e6e73;margin:22px 0 6px">${esc(s.title)}</h2>` +
      (s.lines.length > 0 ? `<ul style="margin:0;padding-left:18px">${s.lines.map(line).join("")}</ul>` : `<p style="margin:0">${esc(s.empty ?? "")}</p>`),
  );
  return `<div style="font:15px/1.5 -apple-system,Segoe UI,sans-serif;color:#1d1d1f;max-width:640px">${parts.join("")}<p style="margin-top:24px;font-size:13px"><a href="${HQ_BASE}/admin/hq">Open HQ</a></p></div>`;
}

/** Today's email: weekly on a Sunday (or when asked), an alert when something closes soon, else null. */
export async function buildEmail(db: D1Database, today: string, opts: { weekly?: boolean } = {}): Promise<HqEmail | null> {
  const weekly = opts.weekly ?? isSunday(today);
  const alerts = await alertLines(db, today);
  if (!weekly && alerts.length === 0) return null;
  const sections: Section[] = [...(alerts.length > 0 ? [{ title: "Closing soon", lines: alerts }] : []), ...(weekly ? await weeklySections(db, today) : [])];
  const subject = weekly ? `your week · ${dayMonth(today, today)}` : alerts.length === 1 ? alerts[0].text : `${alerts.length} deadlines close soon`;
  return { kind: weekly ? "weekly" : "alert", subject: `HQ · ${subject}`.replace(/\s+/g, " "), text: asText(sections), html: asHtml(sections), alerts: alerts.length };
}

// --- sending ------------------------------------------------------------------------------

const HQ_FROM = { name: "HQ", email: "hq@blessedshoh.dev" };

export interface HqEmailEnv {
  DB: D1Database;
  EMAIL?: SendEmail;
  /** The owner's inbox, a Worker secret (never in the public repo). */
  HQ_EMAIL_TO?: string;
}

/**
 * Sends today's email. The scheduled run claims the day first, so a retried run sends once;
 * a failed send gives the claim back. A send by hand is always the weekly email and claims
 * nothing.
 */
export async function sendHqEmail(env: HqEmailEnv, today: string, opts: { manual: boolean }): Promise<"sent" | "empty" | "already" | "not-configured"> {
  if (!env.EMAIL || !env.HQ_EMAIL_TO) return "not-configured";
  const email = await buildEmail(env.DB, today, opts.manual ? { weekly: true } : {});
  if (!email) return "empty";
  if (!opts.manual) {
    const claim = await env.DB.prepare("INSERT OR IGNORE INTO hq_digests (day, entries) VALUES (?, ?)").bind(today, email.alerts).run();
    if (!claim.meta.changes) return "already";
  }
  try {
    await env.EMAIL.send({ from: HQ_FROM, to: env.HQ_EMAIL_TO, subject: email.subject, text: email.text, html: email.html });
  } catch (error) {
    if (!opts.manual) await env.DB.prepare("DELETE FROM hq_digests WHERE day = ?").bind(today).run();
    throw error;
  }
  return "sent";
}

/** The last email the schedule sent. */
export async function lastEmail(db: D1Database): Promise<{ day: string; sent_at: string } | null> {
  return db.prepare("SELECT day, sent_at FROM hq_digests ORDER BY day DESC LIMIT 1").first<{ day: string; sent_at: string }>();
}
