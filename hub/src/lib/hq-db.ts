// HQ reads and writes. Only /admin/hq pages call these, and the middleware has already
// checked the admin's sign-in by then. Every write is logged in the same batch.

import { logStatement } from "./admin.ts";
import {
  BOARD_DEFAULT_TYPES,
  DATE_FIELDS,
  OPEN_STATUSES,
  STATUSES,
  addDays,
  filterWhere,
  importStatements,
  type DateField,
  type Filters,
  type ItemInput,
  type ParsedExport,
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
  // Coming up: open deadlines, plus events and decisions on anything not closed.
  const upcoming = (await dateEntries(db, f, today, horizon, ["deadline", "event", "decision"])).filter((e) =>
    e.field === "deadline" ? (OPEN_STATUSES as readonly string[]).includes(e.status) : !["dropped", "rejected"].includes(e.status),
  );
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
  p.details, p.next_action, JSON.stringify(p.links), p.source_chat, p.unconfirmed,
];

/** Saves an edit (marking it newer than the last import) or adds a manual item. Returns its id. */
export async function saveItem(db: D1Database, who: string, id: number | null, p: ItemInput): Promise<number> {
  if (id === null) {
    const extId = `manual-${Date.now().toString(36)}`;
    const [inserted] = await db.batch([
      db
        .prepare(
          `INSERT INTO hq_items (source, ext_id, type, title, organization, status, priority, deadline, submitted, decision, event,
           details, next_action, links, source_chat, unconfirmed, edited_at) VALUES ('manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           RETURNING id`,
        )
        .bind(extId, ...editable(p)),
      logStatement(db, who, "hq", `Added "${p.title}"`),
    ]);
    return Number((inserted.results[0] as { id: number }).id);
  }
  await db.batch([
    db
      .prepare(
        `UPDATE hq_items SET type = ?, title = ?, organization = ?, status = ?, priority = ?, deadline = ?, submitted = ?, decision = ?,
         event = ?, details = ?, next_action = ?, links = ?, source_chat = ?, unconfirmed = ?, edited_at = datetime('now'),
         updated_at = datetime('now') WHERE id = ?`,
      )
      .bind(...editable(p), id),
    logStatement(db, who, "hq", `Edited "${p.title}"`),
  ]);
  return id;
}

export async function setStatus(db: D1Database, who: string, id: number, status: Status) {
  const row = await db.prepare("SELECT title, status FROM hq_items WHERE id = ?").bind(id).first<{ title: string; status: string }>();
  if (!row || row.status === status) return;
  await db.batch([
    db.prepare("UPDATE hq_items SET status = ?, edited_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").bind(status, id),
    logStatement(db, who, "hq", `Moved "${row.title}" from ${row.status} to ${status}`),
  ]);
}

export async function deleteItem(db: D1Database, who: string, id: number) {
  const row = await db.prepare("SELECT title FROM hq_items WHERE id = ?").bind(id).first<{ title: string }>();
  if (!row) return;
  await db.batch([
    db.prepare("DELETE FROM hq_links WHERE from_item = ? OR to_item = ?").bind(id, id),
    db.prepare("DELETE FROM hq_items WHERE id = ?").bind(id),
    logStatement(db, who, "hq", `Deleted "${row.title}"`),
  ]);
}

// --- import ---------------------------------------------------------------------------

export interface ImportResult {
  source: string;
  /** Items in the export. */
  items: number;
  /** Items written now (new or updated). */
  written: number;
  /** Items left alone because they were edited here after their last import. */
  kept: number;
  /** Everything this source now holds in HQ. */
  total: number;
}

/**
 * Imports one parsed export from the dashboard: the same upserts as scripts/hq-import.mjs,
 * run as one D1 batch (all or nothing) together with its change-log entry.
 */
export async function importExport(
  db: D1Database,
  who: string,
  exp: ParsedExport,
  options: { overwrite: boolean; now?: string },
): Promise<ImportResult> {
  const now = options.now ?? new Date().toISOString().replace("T", " ").slice(0, 19); // datetime('now')'s format
  const statements = importStatements(exp, { overwrite: options.overwrite, now }).map((sql) => db.prepare(sql));
  await db.batch([...statements, logStatement(db, who, "hq", `Imported ${exp.items.length} ${exp.source} items`)]);
  const row = await db
    .prepare("SELECT COUNT(*) AS total, COALESCE(SUM(imported_at = ?), 0) AS written FROM hq_items WHERE source = ?")
    .bind(now, exp.source)
    .first<{ total: number; written: number }>();
  const written = Number(row?.written ?? 0);
  return { source: exp.source, items: exp.items.length, written, kept: exp.items.length - written, total: Number(row?.total ?? 0) };
}
