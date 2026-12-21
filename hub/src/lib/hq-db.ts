// HQ reads and writes. Only /admin/hq pages call these, and the middleware has already
// checked the admin's sign-in by then. Every write goes through record(), so it is logged and
// can be undone.

import { record } from "./hq-history.ts";
import { Invalid } from "./validate.ts";
import {
  BOARD_DEFAULT_TYPES,
  DATE_FIELDS,
  OPEN_STATUSES,
  STATUSES,
  STATUS_LABELS,
  addDays,
  filterWhere,
  manualId,
  type DateField,
  type Filters,
  type ItemInput,
  type Status,
} from "./hq.ts";

export interface HqItem {
  id: number;
  source: string;
  ext_id: string;
  type: string;
  title: string;
  organization: string;
  status: Status;
  priority: "high" | "medium" | "low";
  deadline: string | null;
  submitted: string | null;
  decision: string | null;
  event: string | null;
  details: string;
  next_action: string;
  links: string;
  source_chat: string;
  unconfirmed: number;
  meta: string;
  imported_at: string | null;
  edited_at: string | null;
  created_at: string;
  updated_at: string;
  area: string;
}

/** One date on one item, for the dashboard and the calendar. */
export interface DateEntry {
  day: string;
  field: DateField;
  id: number;
  title: string;
  type: string;
  status: Status;
  priority: string;
  source: string;
  organization: string;
}

export const linksOf = (item: Pick<HqItem, "links">): string[] => {
  try {
    const value = JSON.parse(item.links);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
};

const PRIORITY_ORDER = "CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END";
const STATUS_ORDER = `CASE status ${STATUSES.map((s, i) => `WHEN '${s}' THEN ${i}`).join(" ")} END`;
const inList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", "); // fixed lists only, never user input
const CLOSED = ["done", "dropped", "rejected", "accepted"];

/** Every dated entry in [from, to] matching the filters, earliest first. */
export async function dateEntries(db: D1Database, f: Filters, from: string, to: string, fields: readonly DateField[] = DATE_FIELDS): Promise<DateEntry[]> {
  const { sql, binds } = filterWhere(f);
  const parts = fields.map(
    (field) =>
      `SELECT ${field} AS day, '${field}' AS field, id, title, type, status, priority, source, organization FROM hq_items WHERE ${field} BETWEEN ? AND ? AND ${sql}`,
  );
  const all = fields.flatMap(() => [from, to, ...binds]);
  // A UNION can only be ordered by result columns, so the priority expression sorts an outer query.
  const { results } = await db
    .prepare(`SELECT * FROM (${parts.join(" UNION ALL ")}) ORDER BY day, ${PRIORITY_ORDER}, title`)
    .bind(...all)
    .all<DateEntry>();
  return results;
}

/** Coming up: open deadlines, plus events and decisions on anything not closed. */
export async function upcomingDates(db: D1Database, f: Filters, from: string, to: string): Promise<DateEntry[]> {
  return (await dateEntries(db, f, from, to, ["deadline", "event", "decision"])).filter((e) =>
    e.field === "deadline" ? (OPEN_STATUSES as readonly string[]).includes(e.status) : !["dropped", "rejected"].includes(e.status),
  );
}

export async function dashboard(db: D1Database, f: Filters, today: string) {
  const { sql, binds } = filterWhere(f);
  const horizon = addDays(today, 30);
  const [overdue, next, statuses, unconfirmed] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT * FROM hq_items WHERE deadline < ? AND status IN (${inList(OPEN_STATUSES)}) AND ${sql} ORDER BY deadline, ${PRIORITY_ORDER} LIMIT 50`,
      )
      .bind(today, ...binds),
    db
      .prepare(
        `SELECT * FROM hq_items WHERE next_action != '' AND status NOT IN (${inList(CLOSED)}) AND ${sql}
         ORDER BY ${PRIORITY_ORDER}, COALESCE(deadline, event, '9999-12-31'), updated_at DESC LIMIT 25`,
      )
      .bind(...binds),
    db.prepare(`SELECT status, COUNT(*) AS n FROM hq_items WHERE ${sql} GROUP BY status ORDER BY ${STATUS_ORDER}`).bind(...binds),
    db.prepare(`SELECT COUNT(*) AS n FROM hq_items WHERE unconfirmed = 1 AND status NOT IN (${inList(CLOSED)}) AND ${sql}`).bind(...binds),
  ]);
  const upcoming = await upcomingDates(db, f, today, horizon);
  return {
    overdue: overdue.results as unknown as HqItem[],
    upcoming,
    horizon,
    nextActions: next.results as unknown as HqItem[],
    statusCounts: statuses.results as unknown as { status: Status; n: number }[],
    unconfirmed: Number((unconfirmed.results[0] as { n: number } | undefined)?.n ?? 0),
  };
}

/** The board's cards: the chosen types, or applications, programs and scholarships. */
export async function boardItems(db: D1Database, f: Filters): Promise<HqItem[]> {
  const scoped = f.types.length > 0 ? f : { ...f, types: [...BOARD_DEFAULT_TYPES] };
  const { sql, binds } = filterWhere(scoped);
  const { results } = await db
    .prepare(`SELECT * FROM hq_items WHERE ${sql} ORDER BY ${STATUS_ORDER}, ${PRIORITY_ORDER}, COALESCE(deadline, '9999-12-31'), title`)
    .bind(...binds)
    .all<HqItem>();
  return results;
}

export type ItemOrder = "deadline" | "updated" | "title" | "priority";
const ORDERS: Record<ItemOrder, string> = {
  deadline: "deadline IS NULL, deadline, title",
  updated: "updated_at DESC",
  title: "title",
  priority: `${PRIORITY_ORDER}, deadline IS NULL, deadline`,
};

export async function listItems(db: D1Database, f: Filters, order: ItemOrder = "deadline"): Promise<HqItem[]> {
  const { sql, binds } = filterWhere(f);
  const { results } = await db.prepare(`SELECT * FROM hq_items WHERE ${sql} ORDER BY ${ORDERS[order]} LIMIT 1000`).bind(...binds).all<HqItem>();
  return results;
}

export interface Related {
  id: number;
  title: string;
  type: string;
  status: Status;
  source: string;
}

/** An item and the items it links to or is linked from. */
export async function getItem(db: D1Database, id: number): Promise<{ item: HqItem; related: Related[] } | null> {
  const [found, related] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT * FROM hq_items WHERE id = ?").bind(id),
    db
      .prepare(
        `SELECT DISTINCT i.id, i.title, i.type, i.status, i.source FROM hq_links l
         JOIN hq_items i ON i.id = CASE WHEN l.from_item = ?1 THEN l.to_item ELSE l.from_item END
         WHERE l.from_item = ?1 OR l.to_item = ?1 ORDER BY i.type, i.title`,
      )
      .bind(id),
  ]);
  const item = found.results[0] as unknown as HqItem | undefined;
  return item ? { item, related: related.results as unknown as Related[] } : null;
}

const editable = (p: ItemInput) => [
  p.type, p.title, p.organization, p.status, p.priority, p.deadline, p.submitted, p.decision, p.event,
  p.details, p.next_action, JSON.stringify(p.links), p.source_chat, p.unconfirmed, p.area ?? null,
];

/** Refuses an area that doesn't exist or is archived. */
export async function mustBeArea(db: D1Database, area: string): Promise<{ id: string; name: string }> {
  const row = await db.prepare("SELECT id, name, archived FROM hq_areas WHERE id = ?").bind(area).first<{ id: string; name: string; archived: number }>();
  if (!row) throw new Invalid(`There is no area "${area}" in HQ.`);
  if (row.archived) throw new Invalid(`The area "${row.name}" is archived.`);
  return row;
}

/** ": status Interview, details". Goes into the weekly email too, so notes and details are only named. */
function whatChanged(now: HqItem, p: ItemInput): string {
  const did: string[] = [];
  const name = (label: string, before: unknown, after: unknown) => before !== after && did.push(label);
  name("type", now.type, p.type);
  name("title", now.title, p.title);
  name("organization", now.organization, p.organization);
  name(`status ${STATUS_LABELS[p.status]}`, now.status, p.status);
  name(`priority ${p.priority}`, now.priority, p.priority);
  for (const f of DATE_FIELDS) name(p[f] ? `${f} ${p[f]}` : `no ${f}`, now[f], p[f]);
  name("details", now.details, p.details);
  name("next action", now.next_action, p.next_action);
  name("links", now.links, JSON.stringify(p.links));
  name("source chat", now.source_chat, p.source_chat);
  name(p.unconfirmed ? "marked unconfirmed" : "confirmed", now.unconfirmed, p.unconfirmed);
  if (p.area !== undefined) name(`area ${p.area}`, now.area, p.area);
  return did.length > 0 ? `: ${did.join(", ")}` : "";
}

/** Saves an edit (marking it newer than the last import) or adds a manual item. Returns its id. */
export async function saveItem(db: D1Database, who: string, id: number | null, p: ItemInput): Promise<number> {
  if (id === null) {
    if (p.area !== undefined) await mustBeArea(db, p.area);
    const [inserted] = await record(db, who, `Added "${p.title}"`, [
      db
        .prepare(
          `INSERT INTO hq_items (source, ext_id, type, title, organization, status, priority, deadline, submitted, decision, event,
           details, next_action, links, source_chat, unconfirmed, area, edited_at) VALUES ('manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, 'career'), datetime('now'))
           RETURNING id`,
        )
        .bind(manualId(), ...editable(p)),
    ]);
    return Number((inserted.results[0] as { id: number }).id);
  }
  const now = await db.prepare("SELECT * FROM hq_items WHERE id = ?").bind(id).first<HqItem>();
  if (p.area !== undefined && now?.area !== p.area) await mustBeArea(db, p.area);
  await record(db, who, `Edited "${p.title}"${now ? whatChanged(now, p) : ""}`, [
    db
      .prepare(
        `UPDATE hq_items SET type = ?, title = ?, organization = ?, status = ?, priority = ?, deadline = ?, submitted = ?, decision = ?,
         event = ?, details = ?, next_action = ?, links = ?, source_chat = ?, unconfirmed = ?, area = COALESCE(?, area), edited_at = datetime('now'),
         updated_at = datetime('now') WHERE id = ?`,
      )
      .bind(...editable(p), id),
    // Only career contacts are followed up.
    db.prepare("UPDATE hq_contacts SET follow_up = NULL WHERE item_id = ?1 AND (SELECT area FROM hq_items WHERE id = ?1) != 'career'").bind(id),
  ]);
  return id;
}

export async function setStatus(db: D1Database, who: string, id: number, status: Status) {
  const row = await db.prepare("SELECT title, status FROM hq_items WHERE id = ?").bind(id).first<{ title: string; status: string }>();
  if (!row) throw new Invalid("That card could not be found.");
  if (row.status === status) return;
  await record(db, who, `Moved "${row.title}" from ${row.status} to ${status}`, [
    db.prepare("UPDATE hq_items SET status = ?, edited_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").bind(status, id),
  ]);
}

export async function deleteItem(db: D1Database, who: string, id: number) {
  const row = await db.prepare("SELECT title FROM hq_items WHERE id = ?").bind(id).first<{ title: string }>();
  if (!row) return;
  await record(db, who, `Deleted "${row.title}"`, [
    db.prepare("DELETE FROM hq_links WHERE from_item = ? OR to_item = ?").bind(id, id),
    db.prepare("DELETE FROM hq_items WHERE id = ?").bind(id),
  ]);
}
