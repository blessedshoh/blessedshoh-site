// HQ's history: every write is recorded with what it changed, so Claude can save on its own
// and the owner can review and undo.
//
// The before and after of each row are taken by triggers (migrations 0005 and 0006), so no write has to
// remember to do it. The triggers run only while hq_state.recording holds a batch id, which
// record() sets and clears inside the same database batch as the write.

import { addDays } from "./hq.ts";
import { logStatement } from "./log.ts";
import { Invalid } from "./validate.ts";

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
  hq_documents: { key: ["item_id"], columns: ["item_id", "store_only"] },
  // A file's text lives in hq_blobs, which isn't recorded: the history would copy it.
  hq_files: { key: ["id"], columns: ["id", "item_id", "number", "key", "name", "note", "who", "created_at"] },
  hq_touches: { key: ["id"], columns: ["id", "item_id", "day", "channel", "direction", "summary", "created_at"] },
  hq_letters: {
    key: ["referee_id", "app_id"],
    columns: ["referee_id", "app_id", "status", "due", "requested_on", "reminded_on", "submitted_on", "note", "updated_at"],
  },
  hq_requirements: { key: ["doc_id", "app_id"], columns: ["doc_id", "app_id", "requirement", "status", "note", "updated_at", "file_id"] },
  hq_firms: { key: ["name"], columns: ["name", "app_limit", "used_outside", "sponsorship", "notes", "updated_at"] },
  hq_links: { key: ["from_item", "to_item"], columns: ["from_item", "to_item"] },
  hq_pages: { key: ["slug"], columns: ["slug", "area", "title", "body", "version", "updated_at"] },
  hq_journal: { key: ["id"], columns: ["id", "day", "area", "text", "milestone", "item_id", "who", "created_at"] },
};

/** The triggers migrations 0005 and 0006 make. A test keeps the two the same. */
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
  WHEN 'hq_documents' THEN ${itemArea("hq_documents", "item_id")}
  WHEN 'hq_files' THEN ${itemArea("hq_files", "item_id")}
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

// --- the review list ---------------------------------------------------------------------------

export interface Change {
  id: number;
  batch: string;
  at: string;
  who: string;
  via: Via;
  area: string | null;
  summary: string;
  /** A journal entry's text, cut to 200 characters; "" for anything else. */
  detail: string;
  undone_at: string | null;
  undoable: boolean;
}

/** Changes, newest first. `unseen`: saved by Claude, not undone, and since the owner last marked all seen. */
export async function listChanges(db: D1Database, opts: { unseen?: boolean; since?: string; limit?: number } = {}): Promise<Change[]> {
  const where = ["1 = 1"];
  if (opts.unseen) where.push("h.via != 'site' AND h.undone_at IS NULL AND h.id > COALESCE((SELECT CAST(value AS INTEGER) FROM hq_state WHERE key = 'seen'), 0)");
  if (opts.since) where.push("h.at >= ?");
  const { results } = await db
    .prepare(
      `SELECT h.id, h.batch, h.at, h.who, h.via, h.area, h.summary, h.undone_at,
       COALESCE((SELECT substr(${at("hq_journal", "text")}, 1, 200) FROM hq_history_rows r WHERE r.batch = h.batch AND r.tbl = 'hq_journal' ORDER BY r.id LIMIT 1), '') AS detail,
       EXISTS (SELECT 1 FROM hq_history_rows r WHERE r.batch = h.batch) AS has_rows
       FROM hq_history h WHERE ${where.join(" AND ")} ORDER BY h.id DESC LIMIT ?`,
    )
    .bind(...(opts.since ? [opts.since] : []), opts.limit ?? 100)
    .all<Omit<Change, "undoable"> & { has_rows: number }>();
  return results.map(({ has_rows, ...c }) => ({ ...c, undoable: has_rows === 1 && c.undone_at === null }));
}

/** Marks every change up to `upTo` (the newest one on the page) as seen. Never moves back. */
export async function markSeen(db: D1Database, upTo: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO hq_state (key, value) VALUES ('seen', ?)
       ON CONFLICT (key) DO UPDATE SET value = MAX(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER))`,
    )
    .bind(String(upTo))
    .run();
}

/** Clears changes older than 180 days. Returns how many. */
export async function pruneHistory(db: D1Database, today: string): Promise<number> {
  const cutoff = `${addDays(today, -180)} 00:00:00`;
  const [, gone] = await db.batch([
    db.prepare("DELETE FROM hq_history_rows WHERE batch IN (SELECT batch FROM hq_history WHERE at < ?)").bind(cutoff),
    db.prepare("DELETE FROM hq_history WHERE at < ? RETURNING id").bind(cutoff),
  ]);
  return gone.results.length;
}

// --- undo ----------------------------------------------------------------------------------------

type Value = string | number | null;
type Row = Record<string, Value>;
interface RowChange {
  table: string;
  key: Value[];
  before: Row | null;
  after: Row | null;
  now: Row | null;
}

/** Not compared when looking for later changes: they move with every save. */
const BOOKKEEPING = new Set(["updated_at", "edited_at", "imported_at", "version"]);
const idOf = (table: string, key: Value[]) => `${table}:${JSON.stringify(key)}`;
const keyOf = (table: string, row: Row) => HISTORY_TABLES[table].key.map((k) => row[k]);
/** `t`'s key equals the JSON array in json_each row `k`. */
const keyMatch = (table: string, alias: string) => HISTORY_TABLES[table].key.map((c, i) => `${alias}.${c} = json_extract(k.value, '$[${i}]')`).join(" AND ");

const differing = (table: string, a: Row, b: Row) => HISTORY_TABLES[table].columns.filter((c) => !BOOKKEEPING.has(c) && a[c] !== b[c]);
/** A message can be logged for a contact without changing its stage; only its time then shows it. */
const loggedSince = (c: RowChange) => c.table === "hq_contacts" && c.after !== null && c.now !== null && c.after.updated_at !== c.now.updated_at;
const changedSince = (c: RowChange) => (c.after === null || c.now === null ? c.after !== c.now : differing(c.table, c.after, c.now).length > 0 || loggedSince(c));

/** What a change did to each row, first before to last after, with the row as it is now. */
async function rowChanges(db: D1Database, batch: string): Promise<RowChange[]> {
  const { results } = await db
    .prepare("SELECT tbl, key, before, after FROM hq_history_rows WHERE batch = ? ORDER BY id")
    .bind(batch)
    .all<{ tbl: string; key: string; before: string | null; after: string | null }>();
  const parse = (table: string, json: string | null): Row | null => {
    if (json === null) return null;
    const values = JSON.parse(json) as Value[];
    return Object.fromEntries(HISTORY_TABLES[table].columns.map((c, i) => [c, values[i] ?? null]));
  };
  const changes = new Map<string, RowChange>();
  for (const r of results) {
    const key = JSON.parse(r.key) as Value[];
    const seen = changes.get(idOf(r.tbl, key));
    if (seen) seen.after = parse(r.tbl, r.after);
    else changes.set(idOf(r.tbl, key), { table: r.tbl, key, before: parse(r.tbl, r.before), after: parse(r.tbl, r.after), now: null });
  }
  const list = [...changes.values()].filter((c) => c.before !== null || c.after !== null);
  const tables = [...new Set(list.map((c) => c.table))];
  if (tables.length === 0) return [];
  const current = await db.batch<Row>(
    tables.map((t) => db.prepare(`SELECT t.* FROM ${t} t JOIN json_each(?) k ON ${keyMatch(t, "t")}`).bind(JSON.stringify(list.filter((c) => c.table === t).map((c) => c.key)))),
  );
  tables.forEach((t, i) => {
    for (const row of current[i].results) {
      const found = changes.get(idOf(t, keyOf(t, row)));
      if (found) found.now = row;
    }
  });
  return list;
}

export interface Conflict {
  table: string;
  title: string;
  fields: { name: string; saved: string; now: string }[];
}

/** Where a record no longer is as the change left it, for the page to show both versions. */
export async function changeConflicts(db: D1Database, batch: string): Promise<Conflict[]> {
  const changed = (await rowChanges(db, batch)).filter(changedSince);
  const itemIds = changed.flatMap((c) => (typeof c.key[0] === "number" ? [Number((c.now ?? c.after ?? c.before)!.item_id ?? c.key[0])] : []));
  const { results } = await db.prepare("SELECT id, title FROM hq_items WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(itemIds)).all<{ id: number; title: string }>();
  const titles = new Map(results.map((r) => [r.id, r.title]));
  return changed.map((c) => {
    const row = (c.now ?? c.after ?? c.before)!;
    const title = String(row.title ?? row.name ?? titles.get(Number(row.item_id ?? c.key[0])) ?? "");
    const fields =
      c.after === null || c.now === null
        ? [{ name: "record", saved: c.after ? "there" : "removed", now: c.now ? "there" : "removed" }]
        : differing(c.table, c.after, c.now).map((name) => ({ name, saved: String(c.after![name] ?? ""), now: String(c.now![name] ?? "") }));
    if (fields.length === 0) fields.push({ name: "contact log", saved: "nothing later", now: "something was logged since" });
    return { table: c.table, title, fields };
  });
}

const added = (c: RowChange) => c.before === null;
/** What depends on a record this change added (or, for a referee, on the flag it set). Undoing would take or orphan these rows. */
const POINTERS: { parent: string; when: (c: RowChange) => boolean; children: [table: string, column: string][] }[] = [
  {
    parent: "hq_items",
    when: added,
    children: [
      ["hq_contacts", "item_id"], ["hq_touches", "item_id"], ["hq_letters", "referee_id"], ["hq_letters", "app_id"],
      ["hq_requirements", "doc_id"], ["hq_requirements", "app_id"], ["hq_links", "from_item"], ["hq_links", "to_item"], ["hq_journal", "item_id"],
      ["hq_documents", "item_id"], ["hq_files", "item_id"],
    ],
  },
  { parent: "hq_files", when: added, children: [["hq_requirements", "file_id"]] },
  { parent: "hq_areas", when: added, children: [["hq_items", "area"], ["hq_pages", "area"], ["hq_journal", "area"]] },
  { parent: "hq_contacts", when: added, children: [["hq_touches", "item_id"]] },
  { parent: "hq_contacts", when: (c) => c.after?.is_referee === 1 && c.before?.is_referee !== 1, children: [["hq_letters", "referee_id"]] },
];

/** The entries whose undone mark flips when `batch` is undone: it, the one it had undone, and so on back. */
async function undoChain(db: D1Database, batch: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      `WITH RECURSIVE chain (n, batch, undoes) AS (
         SELECT 0, batch, undoes FROM hq_history WHERE batch = ?
         UNION ALL SELECT n + 1, h.batch, h.undoes FROM chain JOIN hq_history h ON h.batch = chain.undoes
       ) SELECT batch FROM chain ORDER BY n`,
    )
    .bind(batch)
    .all<{ batch: string }>();
  return results.map((r) => r.batch);
}

/**
 * Puts back what a change replaced. Refused when a record changed again since, or when
 * undoing would delete something that has since gained records of its own.
 */
export async function undoChange(db: D1Database, who: string, batch: string): Promise<void> {
  const entry = await db.prepare("SELECT summary, undone_at FROM hq_history WHERE batch = ?").bind(batch).first<{ summary: string; undone_at: string | null }>();
  if (!entry) throw new Invalid("That change was not found.");
  if (entry.undone_at) throw new Invalid("That change was already undone.");
  const changes = await rowChanges(db, batch);
  if (changes.length === 0) throw new Invalid("That change can't be undone.");
  if (changes.some(changedSince)) throw new Invalid("This changed again since, so it can't be undone here. Both versions are shown under the change.");

  const mine = new Set(changes.map((c) => idOf(c.table, c.key)));
  const pointers = POINTERS.flatMap(({ parent, when, children }) => {
    const keys = changes.filter((c) => c.table === parent && when(c)).map((c) => c.key[0]);
    return keys.length === 0 ? [] : children.map(([table, column]) => ({ table, sql: `SELECT * FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?))`, keys }));
  });
  if (pointers.length > 0) {
    const found = await db.batch<Row>(pointers.map((p) => db.prepare(p.sql).bind(JSON.stringify(p.keys))));
    if (found.some((r, i) => r.results.some((row) => !mine.has(idOf(pointers[i].table, keyOf(pointers[i].table, row)))))) {
      throw new Invalid("Something was added to this since, so undoing it would lose that too.");
    }
  }

  // One statement per table: put rows back parents first, then remove added rows children first.
  // An upsert, never INSERT OR REPLACE, which would delete the row and cascade to its children.
  const tables = Object.keys(HISTORY_TABLES);
  const restore = tables.flatMap((table) => {
    const rows = changes.filter((c) => c.table === table && c.before !== null);
    if (rows.length === 0) return [];
    const { key, columns } = HISTORY_TABLES[table];
    const values = rows.map((c) => columns.map((n) => (n === "version" && c.now ? Number(c.now.version) + 1 : c.before![n])));
    const others = columns.filter((c) => !key.includes(c));
    return [
      db
        .prepare(
          `INSERT INTO ${table} (${columns.join(", ")}) SELECT ${columns.map((_, i) => `json_extract(value, '$[${i}]')`).join(", ")} FROM json_each(?) WHERE true
           ON CONFLICT (${key.join(", ")}) DO ${others.length > 0 ? `UPDATE SET ${others.map((c) => `${c} = excluded.${c}`).join(", ")}` : "NOTHING"}`,
        )
        .bind(JSON.stringify(values)),
    ];
  });
  const remove = [...tables].reverse().flatMap((table) => {
    const keys = changes.filter((c) => c.table === table && c.before === null).map((c) => c.key);
    return keys.length === 0 ? [] : [db.prepare(`DELETE FROM ${table} WHERE EXISTS (SELECT 1 FROM json_each(?) k WHERE ${keyMatch(table, table)})`).bind(JSON.stringify(keys))];
  });
  // Undoing an undo puts the change back, so that change no longer counts as undone.
  const chain = await undoChain(db, batch);
  const marks = [0, 1].map((side) =>
    db
      .prepare(`UPDATE hq_history SET undone_at = ${side === 0 ? "datetime('now')" : "NULL"} WHERE batch IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(chain.filter((_, i) => i % 2 === side))),
  );
  const own = crypto.randomUUID();
  const summary = entry.summary.startsWith("Undid: ") ? entry.summary.replace("Undid: ", "Put back: ") : `Undid: ${entry.summary.replace(/^Put back: /, "")}`;
  try {
    await record(db, who, summary, [...restore, ...remove, ...marks, db.prepare("UPDATE hq_history SET undoes = ? WHERE batch = ?").bind(batch, own)], { batch: own });
  } catch (error) {
    if (/constraint failed/i.test(String((error as Error).message))) {
      throw new Invalid("This can't be put back: something it belongs to is gone, or it has been added again since.");
    }
    throw error;
  }
}
