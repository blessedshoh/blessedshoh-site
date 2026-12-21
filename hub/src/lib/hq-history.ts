// HQ's history: every write is recorded with what it changed, so Claude can save on its own
// and the owner can review and undo.
//
// The before and after of each row are taken by triggers (migration 0005), so no write has to
// remember to do it. The triggers run only while hq_state.recording holds a batch id, which
// record() sets and clears inside the same database batch as the write.

import { logStatement } from "./log.ts";

/** The recorded tables, parents first, with their columns in table order. */
export const HISTORY_TABLES: Record<string, { key: string[]; columns: string[] }> = {
  hq_areas: { key: ["id"], columns: ["id", "name", "position", "goal", "status_line", "mood", "status_at", "archived"] },
  hq_items: {
    key: ["id"],
    columns: [
      "id", "source", "ext_id", "type", "title", "organization", "status", "priority", "deadline", "submitted", "decision", "event",
      "details", "next_action", "links", "source_chat", "unconfirmed", "meta", "imported_at", "edited_at", "created_at", "updated_at", "area",
    ],
  },
  hq_contacts: { key: ["item_id"], columns: ["item_id", "stage", "is_referee", "email", "linkedin", "connection", "follow_up", "follow_ups_sent", "updated_at"] },
  hq_touches: { key: ["id"], columns: ["id", "item_id", "day", "channel", "direction", "summary", "created_at"] },
  hq_letters: {
    key: ["referee_id", "app_id"],
    columns: ["referee_id", "app_id", "status", "due", "requested_on", "reminded_on", "submitted_on", "note", "updated_at"],
  },
  hq_requirements: { key: ["doc_id", "app_id"], columns: ["doc_id", "app_id", "requirement", "status", "note", "updated_at"] },
  hq_firms: { key: ["name"], columns: ["name", "app_limit", "used_outside", "sponsorship", "notes", "updated_at"] },
  hq_links: { key: ["from_item", "to_item"], columns: ["from_item", "to_item"] },
  hq_pages: { key: ["slug"], columns: ["slug", "area", "title", "body", "version", "updated_at"] },
  hq_journal: { key: ["id"], columns: ["id", "day", "area", "text", "milestone", "item_id", "who", "created_at"] },
};

/** The triggers in migration 0005. A test keeps the two the same. */
export function historyTriggersSql(): string {
  const array = (alias: string, names: string[]) => `json_array(${names.map((n) => `${alias}.${n}`).join(", ")})`;
  const recording = "(SELECT value FROM hq_state WHERE key = 'recording')";
  return Object.entries(HISTORY_TABLES)
    .flatMap(([table, { key, columns }]) =>
      (["insert", "update", "delete"] as const).map((event) => {
        const row = event === "delete" ? "OLD" : "NEW";
        const before = event === "insert" ? "NULL" : array("OLD", columns);
        const after = event === "delete" ? "NULL" : array("NEW", columns);
        return `CREATE TRIGGER ${table}_history_${event} AFTER ${event.toUpperCase()} ON ${table}
WHEN ${recording} != ''
BEGIN
  INSERT INTO hq_history_rows (batch, tbl, key, before, after)
  VALUES (${recording}, '${table}', ${array(event === "update" ? "OLD" : row, key)}, ${before}, ${after});
END;`;
      }),
    )
    .join("\n");
}

export type Via = "chat" | "sweep" | "site";
export const viaOf = (who: string): Via => (who === "claude-connector" ? "chat" : who === "claude-sweep" ? "sweep" : "site");

const setRecording = (db: D1Database, batch: string) =>
  db.prepare("INSERT INTO hq_state (key, value) VALUES ('recording', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(batch);

const entryStatement = (db: D1Database, who: string, summary: string, batch: string) =>
  db
    .prepare("INSERT INTO hq_history (batch, who, via, summary) VALUES (?, ?, ?, ?) ON CONFLICT (batch) DO UPDATE SET summary = excluded.summary")
    .bind(batch, who, viaOf(who), summary.slice(0, 300));

/** An entry without its rows, for a change too big to undo (an import). */
export const noteChange = (db: D1Database, who: string, summary: string) => entryStatement(db, who, summary, crypto.randomUUID());

const at = (table: string, column: string) => `json_extract(COALESCE(r.after, r.before), '$[${HISTORY_TABLES[table].columns.indexOf(column)}]')`;
const itemArea = (table: string, column: string) => `(SELECT i.area FROM hq_items i WHERE i.id = ${at(table, column)})`;
/** The area a recorded row belongs to: its own, its item's, or career for a firm. */
const ROW_AREA = `CASE r.tbl
  WHEN 'hq_areas' THEN ${at("hq_areas", "id")}
  WHEN 'hq_items' THEN ${at("hq_items", "area")}
  WHEN 'hq_pages' THEN ${at("hq_pages", "area")}
  WHEN 'hq_journal' THEN ${at("hq_journal", "area")}
  WHEN 'hq_firms' THEN 'career'
  WHEN 'hq_contacts' THEN ${itemArea("hq_contacts", "item_id")}
  WHEN 'hq_touches' THEN ${itemArea("hq_touches", "item_id")}
  WHEN 'hq_letters' THEN ${itemArea("hq_letters", "referee_id")}
  WHEN 'hq_requirements' THEN ${itemArea("hq_requirements", "doc_id")}
  WHEN 'hq_links' THEN ${itemArea("hq_links", "from_item")}
END`;

/**
 * Runs `statements` in one database batch and records what they changed under one history
 * entry, with one line in the change log. A write that changes nothing leaves no entry. Calls
 * sharing a `batch` share the entry. Returns the statements' own results.
 */
export async function record(
  db: D1Database,
  who: string,
  summary: string,
  statements: D1PreparedStatement[],
  opts: { batch?: string; log?: boolean } = {},
): Promise<D1Result[]> {
  const batch = opts.batch ?? crypto.randomUUID();
  const results = await db.batch([
    entryStatement(db, who, summary, batch),
    setRecording(db, batch),
    ...statements,
    setRecording(db, ""),
    // A row written back unchanged is no change; keeping it could refuse a later undo.
    db.prepare("DELETE FROM hq_history_rows WHERE batch = ? AND before = after").bind(batch),
    db
      .prepare(`UPDATE hq_history SET area = (SELECT area FROM (SELECT r.id, ${ROW_AREA} AS area FROM hq_history_rows r WHERE r.batch = ?1) WHERE area IS NOT NULL ORDER BY id LIMIT 1) WHERE batch = ?1`)
      .bind(batch),
    db.prepare("DELETE FROM hq_history WHERE batch = ?1 AND NOT EXISTS (SELECT 1 FROM hq_history_rows WHERE batch = ?1)").bind(batch),
    ...(opts.log === false ? [] : [logStatement(db, who, "hq", summary)]),
  ]);
  return results.slice(2, 2 + statements.length);
}
