// HQ phase 2's tracking data: the document checklist, referee letters, networking and firm
// limits. These tables are HQ's own (an import never writes them). Every write goes
// through record(), so it is logged and can be undone.

import { record } from "./hq-history.ts";
import {
  COLUMN_TYPES,
  OPEN_STATUSES,
  STATUSES,
  USED_STATUSES,
  applyTouch,
  filterWhere,
  manualId,
  parseContactDetails,
  stageChange,
  stageFromStatus,
  type CellStatus,
  type Channel,
  type ContactState,
  type Filters,
  type LetterStatus,
  type Requirement,
  type Sponsorship,
  type Stage,
  type Status,
} from "./hq.ts";
import { Invalid } from "./validate.ts";

const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", "); // fixed lists only, never user input
const OPEN = list(OPEN_STATUSES);
const COLUMNS = list(COLUMN_TYPES);
/** The stage a contact without networking state yet is shown in. */
const DEFAULT_STAGE = (alias: string) => `CASE ${alias}.status ${STATUSES.map((s) => `WHEN '${s}' THEN '${stageFromStatus(s)}'`).join(" ")} END`;
const ids = (values: number[]) => JSON.stringify([...new Set(values)]);

async function itemOf(db: D1Database, id: number) {
  return db.prepare("SELECT id, type, title, status, deadline FROM hq_items WHERE id = ?").bind(id).first<{ id: number; type: string; title: string; status: Status; deadline: string | null }>();
}

export async function mustBe(db: D1Database, id: number, types: readonly string[], what: string) {
  const it = await itemOf(db, id);
  if (!it) throw new Invalid(`Item ${id} was not found.`);
  if (!types.includes(it.type)) throw new Invalid(`"${it.title}" is not ${what}.`);
  return it;
}

// --- the document checklist ------------------------------------------------------------

export interface Cell {
  requirement: Requirement;
  status: CellStatus;
  note: string;
  /** False for a document merely linked in an export: shown as required until saved. */
  saved: boolean;
  /** The version of the document this program was sent, or is going to be. */
  file: { id: number; number: number } | null;
}

/** What a save sets. `file_id`: a version, null for none, left out to keep what is there. */
export type CellInput = Pick<Cell, "requirement" | "status" | "note"> & { file_id?: number | null };

export interface MatrixDoc {
  id: number;
  title: string;
  status: Status;
  source: string;
}

export interface MatrixApp extends MatrixDoc {
  type: string;
  organization: string;
  deadline: string | null;
  required: number;
  missing: number;
}

const DONE_CELL: readonly CellStatus[] = ["ready", "uploaded"];

/**
 * Rows are documents, columns are open applications, programs and scholarships. A pair
 * appears when an export linked them or a cell was saved; cells are keyed "doc:app". `files`
 * has each document's versions, newest first.
 */
export async function matrix(
  db: D1Database,
  f: Filters,
): Promise<{ docs: MatrixDoc[]; apps: MatrixApp[]; cells: Record<string, Cell>; files: Record<number, { id: number; number: number }[]> }> {
  const { sql, binds } = filterWhere({ ...f, types: [], statuses: [] }, "a");
  const { results: pairs } = await db
    .prepare(
      `SELECT DISTINCT p.doc_id, p.app_id FROM (
         SELECT d.id AS doc_id, a.id AS app_id FROM hq_links l
           JOIN hq_items d ON d.id IN (l.from_item, l.to_item) AND d.type = 'document'
           JOIN hq_items a ON a.id IN (l.from_item, l.to_item) AND a.id != d.id AND a.type IN (${COLUMNS})
         UNION SELECT doc_id, app_id FROM hq_requirements
       ) p
       JOIN hq_items a ON a.id = p.app_id JOIN hq_items d ON d.id = p.doc_id
       WHERE a.status IN (${OPEN}) AND d.status != 'dropped' AND ${sql}`,
    )
    .bind(...binds)
    .all<{ doc_id: number; app_id: number }>();
  if (pairs.length === 0) return { docs: [], apps: [], cells: {}, files: {} };

  const [docs, apps, saved, stored] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT id, title, status, source FROM hq_items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY title").bind(ids(pairs.map((p) => p.doc_id))),
    db
      .prepare(
        "SELECT id, title, status, source, type, organization, deadline FROM hq_items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY deadline IS NULL, deadline, title",
      )
      .bind(ids(pairs.map((p) => p.app_id))),
    db.prepare("SELECT c.doc_id, c.app_id, c.requirement, c.status, c.note, c.file_id, f.number FROM hq_requirements c LEFT JOIN hq_files f ON f.id = c.file_id WHERE c.app_id IN (SELECT value FROM json_each(?))").bind(ids(pairs.map((p) => p.app_id))),
    db.prepare("SELECT id, item_id, number FROM hq_files WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY number DESC").bind(ids(pairs.map((p) => p.doc_id))),
  ]);
  const docRows = docs.results as unknown as MatrixDoc[];
  const docStatus = new Map(docRows.map((d) => [d.id, d.status]));
  const cells: Record<string, Cell> = {};
  for (const p of pairs) {
    cells[`${p.doc_id}:${p.app_id}`] = { requirement: "required", status: docStatus.get(p.doc_id) === "done" ? "ready" : "missing", note: "", saved: false, file: null };
  }
  for (const r of saved.results as unknown as { doc_id: number; app_id: number; requirement: Requirement; status: CellStatus; note: string; file_id: number | null; number: number | null }[]) {
    const key = `${r.doc_id}:${r.app_id}`;
    if (key in cells) cells[key] = { requirement: r.requirement, status: r.status, note: r.note, saved: true, file: r.file_id === null ? null : { id: r.file_id, number: r.number! } };
  }
  const appRows = (apps.results as unknown as Omit<MatrixApp, "required" | "missing">[]).map((a) => {
    const mine = docRows.map((d) => cells[`${d.id}:${a.id}`]).filter((c) => c && c.requirement === "required");
    return { ...a, required: mine.length, missing: mine.filter((c) => !DONE_CELL.includes(c.status)).length };
  });
  const files: Record<number, { id: number; number: number }[]> = {};
  for (const v of stored.results as unknown as { id: number; item_id: number; number: number }[]) (files[v.item_id] ??= []).push({ id: v.id, number: v.number });
  return { docs: docRows, apps: appRows, cells, files };
}

const NEWEST_FILE = "(SELECT id FROM hq_files WHERE item_id = ?1 ORDER BY number DESC LIMIT 1)";
/**
 * The upsert behind saveCell, for callers that batch several writes (update blocks). A cell that
 * turns "uploaded" with no version chosen gets the newest one, so what was sent is on record.
 */
export const cellStatement = (db: D1Database, docId: number, appId: number, c: CellInput) =>
  db
    .prepare(
      `INSERT INTO hq_requirements (doc_id, app_id, requirement, status, note, file_id)
       VALUES (?1, ?2, ?3, ?4, ?5, COALESCE(?6, CASE WHEN ?4 = 'uploaded' THEN ${NEWEST_FILE} END))
       ON CONFLICT (doc_id, app_id) DO UPDATE SET requirement = excluded.requirement, status = excluded.status,
       note = excluded.note, updated_at = datetime('now'), file_id = CASE
         WHEN ?6 IS NOT NULL THEN ?6
         WHEN ?7 = 0 AND hq_requirements.file_id IS NOT NULL THEN hq_requirements.file_id
         WHEN excluded.status = 'uploaded' AND hq_requirements.status != 'uploaded' THEN ${NEWEST_FILE}
       END`,
    )
    .bind(docId, appId, c.requirement, c.status, c.note, c.file_id ?? null, c.file_id === undefined ? 0 : 1);

export async function saveCell(db: D1Database, who: string, docId: number, appId: number, c: CellInput) {
  const doc = await mustBe(db, docId, ["document"], "a document");
  const app = await mustBe(db, appId, COLUMN_TYPES, "an application, program or scholarship");
  if (c.file_id && !(await db.prepare("SELECT 1 FROM hq_files WHERE id = ? AND item_id = ?").bind(c.file_id, docId).first())) {
    throw new Invalid(`That version isn't one of "${doc.title}"'s files.`);
  }
  await record(db, who, `Checklist: "${doc.title}" for "${app.title}" is ${c.requirement.replace("_", " ")}, ${c.status}`, [
    cellStatement(db, docId, appId, c),
  ]);
}

/** Required documents not yet ready, over every open program (for the dashboard). */
export async function missingDocuments(db: D1Database, f: Filters) {
  const m = await matrix(db, f);
  return { missing: m.apps.reduce((n, a) => n + a.missing, 0), programs: m.apps.filter((a) => a.missing > 0).length };
}

// --- referee letters ---------------------------------------------------------------------

export interface Letter {
  referee_id: number;
  app_id: number;
  app_title: string;
  app_status: Status;
  status: LetterStatus;
  due: string | null;
  /** Its own due date, or the program's deadline. */
  due_effective: string | null;
  requested_on: string | null;
  reminded_on: string | null;
  submitted_on: string | null;
  note: string;
}

export interface Referee {
  id: number;
  title: string;
  organization: string;
  email: string;
  letters: Letter[];
}

export type LetterPatch = Partial<{ status: LetterStatus; due: string | null; requested_on: string | null; reminded_on: string | null; submitted_on: string | null; note: string }>;
const LETTER_FIELDS = ["status", "due", "requested_on", "reminded_on", "submitted_on", "note"] as const;

/** Creates networking state for a contact that has none yet (a no-op otherwise). */
/** Always later than the row's last one, even within a second, so undo can tell that something was saved since. */
const CONTACT_TOUCHED = "updated_at = MAX(datetime('now'), datetime(updated_at, '+1 second'))";

export const ensureContact = (db: D1Database, itemId: number) =>
  db.prepare(`INSERT OR IGNORE INTO hq_contacts (item_id, stage) SELECT i.id, ${DEFAULT_STAGE("i")} FROM hq_items i WHERE i.id = ? AND i.type = 'contact'`).bind(itemId);

export async function referees(db: D1Database): Promise<Referee[]> {
  const [people, letters] = await db.batch<Record<string, unknown>>([
    db.prepare(
      `SELECT i.id, i.title, i.organization, i.details, COALESCE(c.email, '') AS email FROM hq_items i LEFT JOIN hq_contacts c ON c.item_id = i.id
       WHERE i.type = 'contact' AND (c.is_referee = 1 OR i.id IN (SELECT referee_id FROM hq_letters)) ORDER BY i.title`,
    ),
    db.prepare(
      `SELECT l.*, a.title AS app_title, a.status AS app_status, COALESCE(l.due, a.deadline) AS due_effective
       FROM hq_letters l JOIN hq_items a ON a.id = l.app_id ORDER BY due_effective IS NULL, due_effective, a.title`,
    ),
  ]);
  const byReferee = new Map<number, Letter[]>();
  for (const l of letters.results as unknown as Letter[]) byReferee.set(l.referee_id, [...(byReferee.get(l.referee_id) ?? []), l]);
  return (people.results as unknown as { id: number; title: string; organization: string; details: string; email: string }[]).map((p) => ({
    id: p.id,
    title: p.title,
    organization: p.organization,
    email: p.email || parseContactDetails(p.details).email,
    letters: byReferee.get(p.id) ?? [],
  }));
}

/** The writes behind saveLetter (networking state, the referee flag, the letter), for batching. */
export function letterStatements(db: D1Database, refereeId: number, appId: number, patch: LetterPatch) {
  const given = LETTER_FIELDS.filter((k) => patch[k] !== undefined);
  const cols = ["referee_id", "app_id", ...given];
  const update = given.length > 0 ? given.map((k) => `${k} = excluded.${k}`).join(", ") + ", updated_at = datetime('now')" : "updated_at = datetime('now')";
  return [
    ensureContact(db, refereeId),
    db.prepare("UPDATE hq_contacts SET is_referee = 1 WHERE item_id = ?").bind(refereeId),
    db
      .prepare(`INSERT INTO hq_letters (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")}) ON CONFLICT (referee_id, app_id) DO UPDATE SET ${update}`)
      .bind(refereeId, appId, ...given.map((k) => patch[k] ?? null)),
  ];
}

/** Creates or updates one letter; only the fields given change. */
export async function saveLetter(db: D1Database, who: string, refereeId: number, appId: number, patch: LetterPatch) {
  const ref = await mustBe(db, refereeId, ["contact"], "a contact");
  const app = await mustBe(db, appId, COLUMN_TYPES, "an application, program or scholarship");
  await record(db, who, `Letter from "${ref.title}" for "${app.title}"${patch.status ? `: ${patch.status.replace("_", " ")}` : " updated"}`, [
    ...letterStatements(db, refereeId, appId, patch),
  ]);
}

export async function markReferee(db: D1Database, who: string, itemId: number, on: boolean) {
  const it = await mustBe(db, itemId, ["contact"], "a contact");
  await record(db, who, `${on ? "Marked" : "Unmarked"} "${it.title}" as a referee`, [
    ensureContact(db, itemId),
    db.prepare(`UPDATE hq_contacts SET is_referee = ?, ${CONTACT_TOUCHED} WHERE item_id = ?`).bind(on ? 1 : 0, itemId),
  ]);
}

/** A new referee: a contact item added here, already marked as a referee. Returns its id. */
export async function addReferee(db: D1Database, who: string, p: { title: string; organization: string; email: string }): Promise<number> {
  const title = p.title.trim().slice(0, 300);
  if (!title) throw new Invalid("Give the referee a name.");
  const extId = manualId();
  const [inserted] = await record(db, who, `Added referee "${title}"`, [
    db
      .prepare("INSERT INTO hq_items (source, ext_id, type, title, organization, status, edited_at) VALUES ('manual', ?, 'contact', ?, ?, 'idea', datetime('now')) RETURNING id")
      .bind(extId, title, p.organization.trim().slice(0, 300)),
    db
      .prepare("INSERT INTO hq_contacts (item_id, stage, is_referee, email) SELECT id, 'to_contact', 1, ? FROM hq_items WHERE source = 'manual' AND ext_id = ?")
      .bind(p.email.trim().slice(0, 200), extId),
  ]);
  return Number((inserted.results[0] as { id: number }).id);
}

// --- networking ---------------------------------------------------------------------------

export interface ContactRow extends ContactState {
  id: number;
  title: string;
  organization: string;
  source: string;
  status: Status;
  priority: string;
  details: string;
  is_referee: number;
  email: string;
  linkedin: string;
  connection: string;
  area: string;
  last_touch: string | null;
}

export interface Touch {
  id: number;
  day: string;
  channel: Channel;
  direction: "out" | "in";
  summary: string;
}

const CONTACT_SELECT = `SELECT i.id, i.title, i.organization, i.source, i.status, i.priority, i.details, i.area,
  COALESCE(c.stage, ${DEFAULT_STAGE("i")}) AS stage, c.follow_up, COALESCE(c.follow_ups_sent, 0) AS follow_ups_sent,
  COALESCE(c.is_referee, 0) AS is_referee, COALESCE(c.email, '') AS email, COALESCE(c.linkedin, '') AS linkedin,
  COALESCE(c.connection, '') AS connection, (SELECT MAX(day) FROM hq_touches t WHERE t.item_id = i.id) AS last_touch
  FROM hq_items i LEFT JOIN hq_contacts c ON c.item_id = i.id WHERE i.type = 'contact'`;

/** Fills in email, connection and LinkedIn from the details when HQ has none stored. */
const withDetails = (r: ContactRow): ContactRow => {
  const parsed = parseContactDetails(r.details);
  return { ...r, email: r.email || parsed.email, linkedin: r.linkedin || parsed.linkedin, connection: r.connection || parsed.connection };
};

/** Contacts, follow-ups due first, then by name. */
export async function contactList(db: D1Database, opts: { stage?: Stage; f?: Filters }): Promise<ContactRow[]> {
  const { sql, binds } = opts.f ? filterWhere({ ...opts.f, types: [], statuses: [] }, "i") : { sql: "1 = 1", binds: [] };
  const stage = opts.stage ? ` AND COALESCE(c.stage, ${DEFAULT_STAGE("i")}) = ?` : "";
  const { results } = await db
    .prepare(`${CONTACT_SELECT} AND ${sql}${stage} ORDER BY c.follow_up IS NULL, c.follow_up, i.title`)
    .bind(...binds, ...(opts.stage ? [opts.stage] : []))
    .all<ContactRow>();
  return results.map(withDetails);
}

export async function stageCounts(db: D1Database): Promise<{ stage: Stage; n: number }[]> {
  const { results } = await db
    .prepare(`SELECT COALESCE(c.stage, ${DEFAULT_STAGE("i")}) AS stage, COUNT(*) AS n FROM hq_items i LEFT JOIN hq_contacts c ON c.item_id = i.id WHERE i.type = 'contact' GROUP BY 1`)
    .all<{ stage: Stage; n: number }>();
  return results;
}

export async function contactState(db: D1Database, itemId: number): Promise<ContactRow | null> {
  const row = await db.prepare(`${CONTACT_SELECT} AND i.id = ?`).bind(itemId).first<ContactRow>();
  return row ? withDetails(row) : null;
}

export async function touches(db: D1Database, itemId: number): Promise<Touch[]> {
  const { results } = await db.prepare("SELECT id, day, channel, direction, summary FROM hq_touches WHERE item_id = ? ORDER BY day DESC, id DESC").bind(itemId).all<Touch>();
  return results;
}

async function mustBeContact(db: D1Database, itemId: number): Promise<ContactRow> {
  await mustBe(db, itemId, ["contact"], "a contact");
  return (await contactState(db, itemId))!;
}

export const writeState = (db: D1Database, itemId: number, s: ContactState) =>
  db.prepare(`UPDATE hq_contacts SET stage = ?, follow_up = ?, follow_ups_sent = ?, ${CONTACT_TOUCHED} WHERE item_id = ?`).bind(s.stage, s.follow_up, s.follow_ups_sent, itemId);

export const touchStatement = (db: D1Database, itemId: number, t: { day: string; channel: Channel; direction: "out" | "in"; summary: string }) =>
  db.prepare("INSERT INTO hq_touches (item_id, day, channel, direction, summary) VALUES (?, ?, ?, ?, ?)").bind(itemId, t.day, t.channel, t.direction, t.summary.slice(0, 1000));

/** Logs a message, call or chat and applies the follow-up rules. Returns the new state. */
/** With `backfill`, a message older than the newest one logged is added without touching the stage or the follow-up. */
export async function logTouch(
  db: D1Database,
  who: string,
  itemId: number,
  t: { day: string; channel: Channel; direction: "out" | "in"; summary: string },
  backfill = false,
): Promise<ContactState> {
  const now = await mustBeContact(db, itemId);
  const old = backfill && (await db.prepare("SELECT 1 FROM hq_touches WHERE item_id = ? AND day > ?").bind(itemId, t.day).first()) !== null;
  const { stage, follow_up, follow_ups_sent } = old ? now : applyTouch(now, t, now.area === "career");
  const next: ContactState = { stage, follow_up, follow_ups_sent };
  await record(db, who, `${t.direction === "out" ? "Wrote to" : "Heard from"} "${now.title}" (${t.channel}, ${t.day})`, [
    ensureContact(db, itemId),
    touchStatement(db, itemId, t),
    writeState(db, itemId, next),
  ]);
  return next;
}

export async function setStage(db: D1Database, who: string, itemId: number, stage: Stage) {
  const now = await mustBeContact(db, itemId);
  if (now.stage === stage) return;
  await record(db, who, `"${now.title}": ${now.stage} to ${stage}`, [ensureContact(db, itemId), writeState(db, itemId, stageChange(now, stage))]);
}

export async function saveContactInfo(db: D1Database, who: string, itemId: number, p: { email: string; linkedin: string; connection: string }) {
  const now = await mustBeContact(db, itemId);
  await record(db, who, `Updated contact details for "${now.title}"`, [
    ensureContact(db, itemId),
    db.prepare(`UPDATE hq_contacts SET email = ?, linkedin = ?, connection = ?, ${CONTACT_TOUCHED} WHERE item_id = ?`).bind(p.email, p.linkedin, p.connection, itemId),
  ]);
}

// --- firms ------------------------------------------------------------------------------------

export interface FirmInput {
  name: string;
  app_limit: number | null;
  used_outside: number;
  sponsorship: Sponsorship;
  notes: string;
}

export interface Firm extends FirmInput {
  /** Applications that took a slot (submitted onwards), plus any made outside HQ. */
  used: number;
  /** Applications still being prepared, which would take a slot. */
  open: number;
  left: number | null;
  flag: "last" | "full" | null;
}

const FIRM_SELECT = `SELECT f.name, f.app_limit, f.used_outside, f.sponsorship, f.notes,
  (SELECT COUNT(*) FROM hq_items i WHERE i.type = 'application' AND trim(i.organization) = f.name COLLATE NOCASE AND i.status IN (${list(USED_STATUSES)})) + f.used_outside AS used,
  (SELECT COUNT(*) FROM hq_items i WHERE i.type = 'application' AND trim(i.organization) = f.name COLLATE NOCASE AND i.status IN ('idea', 'researching', 'in_progress')) AS open
  FROM hq_firms f`;

const withFlag = (f: Omit<Firm, "left" | "flag">): Firm => {
  const left = f.app_limit === null ? null : f.app_limit - f.used;
  return { ...f, left, flag: left === null ? null : left <= 0 ? "full" : left === 1 ? "last" : null };
};

export async function firms(db: D1Database): Promise<Firm[]> {
  const { results } = await db.prepare(`${FIRM_SELECT} ORDER BY f.name COLLATE NOCASE`).all<Omit<Firm, "left" | "flag">>();
  return results.map(withFlag);
}

export async function firmFor(db: D1Database, organization: string): Promise<Firm | null> {
  const name = organization.trim();
  if (!name) return null;
  const row = await db.prepare(`${FIRM_SELECT} WHERE f.name = ? COLLATE NOCASE`).bind(name).first<Omit<Firm, "left" | "flag">>();
  return row ? withFlag(row) : null;
}

export const firmStatement = (db: D1Database, p: FirmInput) =>
  db
    .prepare(
      `INSERT INTO hq_firms (name, app_limit, used_outside, sponsorship, notes) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET app_limit = excluded.app_limit, used_outside = excluded.used_outside,
       sponsorship = excluded.sponsorship, notes = excluded.notes, updated_at = datetime('now')`,
    )
    .bind(p.name.trim().slice(0, 200), p.app_limit, p.used_outside, p.sponsorship, p.notes.slice(0, 2000));

/** Saves a firm by name (case and outer spaces don't matter). */
export async function saveFirm(db: D1Database, who: string, p: FirmInput) {
  const name = p.name.trim().slice(0, 200);
  if (!name) throw new Invalid("Give the firm a name.");
  await record(db, who, `Firm "${name}": ${p.app_limit === null ? "no limit" : `limit ${p.app_limit}`}`, [
    firmStatement(db, { ...p, name }),
  ]);
}

export async function deleteFirm(db: D1Database, who: string, name: string) {
  await record(db, who, `Removed firm "${name.trim()}"`, [db.prepare("DELETE FROM hq_firms WHERE name = ? COLLATE NOCASE").bind(name.trim())]);
}

/** Organizations on applications that have no firm row yet, most applications first. */
export async function firmSuggestions(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT trim(organization) AS name, COUNT(*) AS n FROM hq_items WHERE type = 'application' AND trim(organization) != ''
       AND trim(organization) NOT IN (SELECT name FROM hq_firms) GROUP BY trim(organization) COLLATE NOCASE ORDER BY n DESC, name LIMIT 40`,
    )
    .all<{ name: string }>();
  return results.map((r) => r.name);
}

// --- pickers ----------------------------------------------------------------------------------

export interface Choice {
  id: number;
  title: string;
  source: string;
  organization: string;
}

/** Items of the given types for a picker; `open` keeps only those still in play. */
export async function choices(db: D1Database, types: readonly string[], open = false): Promise<Choice[]> {
  const { results } = await db
    .prepare(
      `SELECT id, title, source, organization FROM hq_items WHERE type IN (SELECT value FROM json_each(?))
       ${open ? `AND status IN (${OPEN})` : "AND status != 'dropped'"} ORDER BY title LIMIT 500`,
    )
    .bind(JSON.stringify(types))
    .all<Choice>();
  return results;
}

export async function deleteLetter(db: D1Database, who: string, refereeId: number, appId: number) {
  const row = await db
    .prepare("SELECT r.title AS ref, a.title AS app FROM hq_letters l JOIN hq_items r ON r.id = l.referee_id JOIN hq_items a ON a.id = l.app_id WHERE l.referee_id = ? AND l.app_id = ?")
    .bind(refereeId, appId)
    .first<{ ref: string; app: string }>();
  if (!row) return;
  await record(db, who, `Removed the letter from "${row.ref}" for "${row.app}"`, [
    db.prepare("DELETE FROM hq_letters WHERE referee_id = ? AND app_id = ?").bind(refereeId, appId),
  ]);
}

// --- dashboard counts ---------------------------------------------------------------------------

/** The dashboard's phase 2 tiles: follow-ups due, letters outstanding, documents missing. */
export async function trackingCounts(db: D1Database, f: Filters, today: string) {
  const [follow, letters] = await db.batch<{ n: number }>([
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM hq_contacts WHERE stage IN ('sent', 'replied') AND follow_up <= ?
         AND NOT (stage = 'sent' AND follow_ups_sent >= 1)`,
      )
      .bind(today),
    db.prepare("SELECT COUNT(*) AS n FROM hq_letters WHERE status NOT IN ('submitted', 'declined')"),
  ]);
  const docs = await missingDocuments(db, f);
  return { followUps: Number(follow.results[0]?.n ?? 0), letters: Number(letters.results[0]?.n ?? 0), missingDocs: docs.missing, docPrograms: docs.programs };
}
