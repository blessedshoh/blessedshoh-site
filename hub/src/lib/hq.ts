// HQ: the owner's private planning records. Everything here is pure (no database), so the
// import script, the admin pages and the tests share one definition of what a valid
// record is. Database reads and writes live in hq-db.ts.

import { Invalid } from "./validate.ts";

export const SOURCES = ["masters", "career", "manual"] as const;
export const TYPES = [
  "application", "program", "scholarship", "deadline", "task", "document",
  "exam", "contact", "note", "target", "goal", "project", "skill",
] as const;
/** Pipeline order: the board's columns run left to right in this order. */
export const STATUSES = [
  "idea", "researching", "in_progress", "submitted", "test", "interview",
  "offer", "accepted", "rejected", "done", "dropped",
] as const;
export const PRIORITIES = ["high", "medium", "low"] as const;
export const DATE_FIELDS = ["deadline", "submitted", "decision", "event"] as const;

export type Source = (typeof SOURCES)[number];
export type ItemType = (typeof TYPES)[number];
export type Status = (typeof STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];
export type DateField = (typeof DATE_FIELDS)[number];

/** Still in play: a missed deadline on one of these is overdue. */
export const OPEN_STATUSES: readonly Status[] = ["idea", "researching", "in_progress", "test", "interview", "offer"];
/** The types the board shows when no type filter is chosen. */
export const BOARD_DEFAULT_TYPES: readonly ItemType[] = ["application", "program", "scholarship"];

export const SOURCE_LABELS: Record<Source, string> = { masters: "Master's", career: "Career", manual: "Added here" };
export const STATUS_LABELS: Record<Status, string> = {
  idea: "Idea", researching: "Researching", in_progress: "In progress", submitted: "Submitted",
  test: "Test", interview: "Interview", offer: "Offer", accepted: "Accepted",
  rejected: "Rejected", done: "Done", dropped: "Dropped",
};
export const TYPE_LABELS: Record<ItemType, string> = {
  application: "Application", program: "Program", scholarship: "Scholarship", deadline: "Deadline",
  task: "Task", document: "Document", exam: "Exam", contact: "Contact", note: "Note",
  target: "Target", goal: "Goal", project: "Project", skill: "Skill",
};
export const DATE_LABELS: Record<DateField, string> = {
  deadline: "Deadline", submitted: "Submitted", decision: "Decision", event: "Event",
};

// --- phase 2: checklist, letters, networking, firms --------------------------------------

/** A contact's networking stage, left to right as outreach progresses. */
export const STAGES = ["to_contact", "sent", "replied", "chat_booked", "chat_done", "referral", "no_reply", "bounced"] as const;
export const LETTER_STATUSES = ["to_ask", "requested", "agreed", "submitted", "declined"] as const;
export const REQUIREMENTS = ["required", "optional", "not_needed"] as const;
export const CELL_STATUSES = ["missing", "drafting", "ready", "uploaded"] as const;
export const CHANNELS = ["email", "linkedin", "call", "chat", "other"] as const;
export const SPONSORSHIP = ["yes", "no", "unknown"] as const;
/** An application in one of these has used up one of the firm's slots. */
export const USED_STATUSES: readonly Status[] = ["submitted", "test", "interview", "offer", "accepted", "rejected"];
/** The checklist's and the letters' columns: things you apply to. */
export const COLUMN_TYPES: readonly ItemType[] = ["application", "program", "scholarship"];

export type Stage = (typeof STAGES)[number];
export type LetterStatus = (typeof LETTER_STATUSES)[number];
export type Requirement = (typeof REQUIREMENTS)[number];
export type CellStatus = (typeof CELL_STATUSES)[number];
export type Channel = (typeof CHANNELS)[number];
export type Sponsorship = (typeof SPONSORSHIP)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  to_contact: "To contact", sent: "Sent", replied: "Replied", chat_booked: "Chat booked",
  chat_done: "Chat done", referral: "Referral", no_reply: "No reply", bounced: "Bounced",
};
export const LETTER_LABELS: Record<LetterStatus, string> = {
  to_ask: "To ask", requested: "Requested", agreed: "Agreed", submitted: "Submitted", declined: "Declined",
};
export const REQUIREMENT_LABELS: Record<Requirement, string> = { required: "Required", optional: "Optional", not_needed: "Not needed" };
export const CELL_LABELS: Record<CellStatus, string> = { missing: "Missing", drafting: "Drafting", ready: "Ready", uploaded: "Uploaded" };
export const CHANNEL_LABELS: Record<Channel, string> = { email: "Email", linkedin: "LinkedIn", call: "Call", chat: "Chat", other: "Other" };

/** The stage an imported contact starts in, from the status the planning chat gave it. */
export function stageFromStatus(status: Status): Stage {
  switch (status) {
    case "submitted":
      return "sent";
    case "in_progress":
      return "replied";
    case "interview":
    case "test":
      return "chat_booked";
    case "offer":
    case "accepted":
      return "referral";
    case "done":
      return "chat_done";
    case "rejected":
    case "dropped":
      return "no_reply";
    default:
      return "to_contact";
  }
}

/** Email, connection and LinkedIn address, as planning chats write them into details. */
export function parseContactDetails(details: string): { email: string; connection: string; linkedin: string } {
  const email = /\bEmail:\s*([^\s,;()<>]+@[^\s,;()<>]+?)[.,;]?(?=\s|$|\()/i.exec(details)?.[1] ?? "";
  const connection = /\bConnection:\s*([^.\n]+)/i.exec(details)?.[1].trim() ?? "";
  const linkedin = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[^\s)"'<>]+/i.exec(details)?.[0] ?? "";
  return { email: email.slice(0, 200), connection: connection.slice(0, 200), linkedin: linkedin.slice(0, 300) };
}

export interface ContactState {
  stage: Stage;
  follow_up: string | null;
  follow_ups_sent: number;
}

const FOLLOW_UP_DAYS = 7;

/**
 * A message to or from a contact. Writing first sets a follow-up a week later; one more
 * message while still waiting is the follow-up (one, then stop); any reply clears it.
 * Only career contacts are followed up; for anyone else pass `followUps` as false.
 */
export function applyTouch(s: ContactState, t: { day: string; direction: "out" | "in" }, followUps = true): ContactState {
  if (!followUps) return { ...applyTouch(s, t), follow_up: null, follow_ups_sent: s.follow_ups_sent };
  const later = addDays(t.day, FOLLOW_UP_DAYS);
  if (t.direction === "in") {
    const stage = s.stage === "to_contact" || s.stage === "sent" || s.stage === "no_reply" ? "replied" : s.stage;
    return { ...s, stage, follow_up: null };
  }
  switch (s.stage) {
    case "to_contact":
    case "no_reply":
    case "bounced":
      return { stage: "sent", follow_up: later, follow_ups_sent: 0 };
    case "sent":
      // The first message logged twice on one day is not a follow-up.
      if (s.follow_ups_sent === 0 && s.follow_up === later) return s;
      return { ...s, follow_up: later, follow_ups_sent: s.follow_ups_sent + 1 };
    case "replied":
      return { ...s, follow_up: later };
    default:
      return s;
  }
}

/**
 * Where a contact stands today: "due" (time to write), "quiet" (followed up once and still
 * nothing: stop and mark no reply), "waiting" (a follow-up date ahead), or null.
 */
export function followUpState(c: ContactState, today: string): "due" | "quiet" | "waiting" | null {
  if ((c.stage !== "sent" && c.stage !== "replied") || !c.follow_up) return null;
  if (c.follow_up > today) return "waiting";
  return c.stage === "sent" && c.follow_ups_sent >= 1 ? "quiet" : "due";
}

/** A stage chosen by hand. Only sent and replied are waiting on the other person. */
export function stageChange(s: ContactState, stage: Stage): ContactState {
  return { ...s, stage, follow_up: stage === "sent" || stage === "replied" ? s.follow_up : null };
}

/** A number of days back, as a person would say it. */
export const ago = (days: number): string =>
  days === 0 ? "today" : days === 1 ? "yesterday" : days < 14 ? `${days} days ago` : days < 60 ? `${Math.round(days / 7)} weeks ago` : `${Math.round(days / 30)} months ago`;

/** A record as stored: the export's fields, checked and tidied. */
export interface ItemInput {
  type: ItemType;
  title: string;
  organization: string;
  status: Status;
  priority: Priority;
  deadline: string | null;
  submitted: string | null;
  decision: string | null;
  event: string | null;
  details: string;
  next_action: string;
  links: string[];
  source_chat: string;
  unconfirmed: 0 | 1;
  /** Left out: an existing item stays where it is, and a new one starts in career. */
  area?: string;
}

export interface ImportedItem extends ItemInput {
  ext_id: string;
  related_ids: string[];
}

export interface ParsedExport {
  source: Exclude<Source, "manual">;
  generated_at: string;
  items: ImportedItem[];
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** An area's id, as in /admin/hq/health. */
export const AREA_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const EXT_ID = /^[a-z0-9][a-z0-9-]{0,119}$/;
/** An id for an item added in HQ. The random part keeps two added in the same millisecond apart. */
export const manualId = () => `manual-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;

export const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

/** A real calendar day as YYYY-MM-DD, or null for an empty value. */
export function isoDay(value: unknown, what: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !ISO_DAY.test(value)) throw new Invalid(`${what} must be a date as YYYY-MM-DD; received ${JSON.stringify(value)}`);
  const [y, m, d] = value.split("-").map(Number);
  const real = new Date(Date.UTC(y, m - 1, d));
  if (real.getUTCFullYear() !== y || real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) {
    throw new Invalid(`${what} ${value} is not a real calendar day`);
  }
  return value;
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Only web, mail and Claude links are kept; anything else (javascript:, data:) is refused. */
export function cleanLinks(value: unknown, what: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Invalid(`${what}: links must be a list`);
  return value.map((link) => {
    const s = String(link).trim();
    if (!/^(https?:\/\/|mailto:)/i.test(s)) throw new Invalid(`${what}: link ${JSON.stringify(s)} must start with https://, http:// or mailto:`);
    return s.slice(0, 500);
  });
}

/** Check one exported record; errors name the record and the field. */
export function normalizeItem(raw: unknown): ImportedItem {
  if (raw === null || typeof raw !== "object") throw new Invalid(`an item is not an object: ${JSON.stringify(raw)?.slice(0, 80)}`);
  const r = raw as Record<string, unknown>;
  const id = String(r.id ?? "");
  if (!EXT_ID.test(id)) throw new Invalid(`item id ${JSON.stringify(r.id)} must be lowercase letters, digits and hyphens`);
  const where = `item ${id}`;
  if (!oneOf(TYPES, r.type)) throw new Invalid(`${where}: type ${JSON.stringify(r.type)} is not one of ${TYPES.join(", ")}`);
  if (!oneOf(STATUSES, r.status)) throw new Invalid(`${where}: status ${JSON.stringify(r.status)} is not one of ${STATUSES.join(", ")}`);
  const priority = r.priority === undefined || r.priority === "" ? "medium" : r.priority;
  if (!oneOf(PRIORITIES, priority)) throw new Invalid(`${where}: priority ${JSON.stringify(r.priority)} is not high, medium or low`);
  const title = text(r.title, 300);
  if (!title) throw new Invalid(`${where}: title is empty`);
  const dates = (r.dates ?? {}) as Record<string, unknown>;
  const details = text(r.details, 8000);
  const related = r.related_ids ?? [];
  if (!Array.isArray(related)) throw new Invalid(`${where}: related_ids must be a list`);
  return {
    ext_id: id,
    type: r.type,
    title,
    organization: text(r.organization, 300),
    status: r.status,
    priority,
    deadline: isoDay(dates.deadline, `${where}: deadline`),
    submitted: isoDay(dates.submitted, `${where}: submitted`),
    decision: isoDay(dates.decision, `${where}: decision`),
    event: isoDay(dates.event, `${where}: event`),
    details,
    next_action: text(r.next_action, 1000),
    links: cleanLinks(r.links, where),
    related_ids: related.map(String).filter((x) => x && x !== id),
    source_chat: text(r.source_chat, 300),
    unconfirmed: /\bUNCONFIRMED\b/.test(details) ? 1 : 0,
  };
}

/**
 * The export inside a file: a JSON document, or the ```json block of a Markdown export
 * (the one holding "items"). Every item is checked; all problems are reported at once.
 */
export function parseExport(contents: string): ParsedExport {
  const body = contents.trimStart().startsWith("{") ? contents : jsonBlock(contents);
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(body);
  } catch (error) {
    throw new Invalid(`the export is not valid JSON: ${(error as Error).message}`);
  }
  if (doc.source !== "masters" && doc.source !== "career") {
    throw new Invalid(`the export's source must be "masters" or "career"; received ${JSON.stringify(doc.source)}`);
  }
  if (!Array.isArray(doc.items)) throw new Invalid("the export has no items list");
  const problems: string[] = [];
  const items: ImportedItem[] = [];
  for (const raw of doc.items) {
    try {
      items.push(normalizeItem(raw));
    } catch (error) {
      if (!(error instanceof Invalid)) throw error;
      problems.push(error.message);
    }
  }
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.ext_id)) problems.push(`item ${item.ext_id} appears more than once`);
    seen.add(item.ext_id);
  }
  if (problems.length > 0) throw new Invalid(`${problems.length} problem(s) in the ${doc.source} export:\n- ${problems.join("\n- ")}`);
  return { source: doc.source, generated_at: String(doc.generated_at ?? ""), items };
}

function jsonBlock(markdown: string): string {
  for (const match of markdown.matchAll(/```json\s*\n([\s\S]*?)\n```/g)) {
    if (/"items"\s*:/.test(match[1])) return match[1];
  }
  throw new Invalid('no ```json block with an "items" list was found in the file');
}

// --- import SQL ---------------------------------------------------------------------

/** A SQLite string literal. Exported for the tests. */
export const sqlString = (value: string | null): string => (value === null ? "NULL" : `'${value.replace(/\u0000/g, "").replace(/'/g, "''")}'`);

/**
 * The statements that import an export: upsert each item by (source, ext_id), then
 * rebuild that source's links. An item edited in the dashboard since its last import is
 * left alone unless `overwrite` is set, so an older export cannot undo newer edits.
 */
export function importSql(exp: ParsedExport, options: { overwrite: boolean; now: string }): string {
  return `${importStatements(exp, options).join("\n")}\n`;
}

/** importSql's statements one by one, for db.batch. Contacts also get networking state, once. */
export function importStatements(exp: ParsedExport, options: { overwrite: boolean; now: string }): string[] {
  const q = sqlString;
  const now = q(options.now);
  const lines: string[] = [];
  for (const it of exp.items) {
    const values = [
      q(exp.source), q(it.ext_id), q(it.type), q(it.title), q(it.organization), q(it.status), q(it.priority),
      q(it.deadline), q(it.submitted), q(it.decision), q(it.event), q(it.details), q(it.next_action),
      q(JSON.stringify(it.links)), q(it.source_chat), String(it.unconfirmed), now, now,
    ].join(", ");
    lines.push(
      `INSERT INTO hq_items (source, ext_id, type, title, organization, status, priority, deadline, submitted, decision, event, details, next_action, links, source_chat, unconfirmed, imported_at, updated_at) VALUES (${values})` +
        ` ON CONFLICT (source, ext_id) DO UPDATE SET type = excluded.type, title = excluded.title, organization = excluded.organization,` +
        ` status = excluded.status, priority = excluded.priority, deadline = excluded.deadline, submitted = excluded.submitted,` +
        ` decision = excluded.decision, event = excluded.event, details = excluded.details, next_action = excluded.next_action,` +
        ` links = excluded.links, source_chat = excluded.source_chat, unconfirmed = excluded.unconfirmed,` +
        ` imported_at = excluded.imported_at, updated_at = excluded.updated_at` +
        (options.overwrite ? ";" : " WHERE hq_items.edited_at IS NULL OR hq_items.edited_at <= hq_items.imported_at;"),
    );
  }
  // Networking state is HQ's own: created for a new contact, never overwritten by an import.
  for (const it of exp.items) {
    if (it.type !== "contact") continue;
    const stage = stageFromStatus(it.status);
    const info = parseContactDetails(it.details);
    lines.push(
      `INSERT OR IGNORE INTO hq_contacts (item_id, stage, follow_up, email, linkedin, connection) SELECT id, ${q(stage)}, ${q(stage === "sent" ? it.deadline : null)},` +
        ` ${q(info.email)}, ${q(info.linkedin)}, ${q(info.connection)} FROM hq_items WHERE source = ${q(exp.source)} AND ext_id = ${q(it.ext_id)};`,
    );
  }
  // Links come only from exports, so this source's are rebuilt whole. A related id resolves
  // to the same source's item first, and to another source's only if this one has none.
  lines.push(`DELETE FROM hq_links WHERE from_item IN (SELECT id FROM hq_items WHERE source = ${q(exp.source)});`);
  for (const it of exp.items) {
    for (const rel of it.related_ids) {
      lines.push(
        `INSERT OR IGNORE INTO hq_links (from_item, to_item) SELECT f.id, t.id FROM hq_items f JOIN hq_items t ON t.ext_id = ${q(rel)}` +
          ` WHERE f.source = ${q(exp.source)} AND f.ext_id = ${q(it.ext_id)}` +
          ` ORDER BY (t.source = ${q(exp.source)}) DESC LIMIT 1;`,
      );
    }
  }
  return lines;
}

// --- dates ----------------------------------------------------------------------------

/** The owner works in Shanghai: "today" and countdowns are counted on that calendar. */
export const HQ_TIME_ZONE = "Asia/Shanghai";

export function todayIn(timeZone = HQ_TIME_ZONE, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const utc = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};

export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / 86_400_000);

export const addDays = (day: string, n: number) => new Date(utc(day) + n * 86_400_000).toISOString().slice(0, 10);

/** The Shanghai day of a database time ("YYYY-MM-DD HH:MM:SS", UTC). */
export const shanghaiDay = (utcTime: string) => new Date(Date.parse(`${utcTime.replace(" ", "T")}Z`) + 8 * 3_600_000).toISOString().slice(0, 10);

/** "5 Jan", with the year when the day is more than half a year away. */
export function dayMonth(day: string, today: string): string {
  const [, d, month, year] = formatDay(day).split(" ");
  return Math.abs(daysBetween(today, day)) > 183 ? `${d} ${month} ${year}` : `${d} ${month}`;
}

/** "Fri 15 Jan 2027" (or "Fri 15 Jan" with `short`). */
export function formatDay(day: string, short = false): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).formatToParts(new Date(utc(day)));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return short ? `${get("weekday")} ${get("day")} ${get("month")}` : `${get("weekday")} ${get("day")} ${get("month")} ${get("year")}`;
}

/** "today", "tomorrow", "in 5 days", "yesterday", "3 days ago". */
export function countdown(today: string, day: string): string {
  const n = daysBetween(today, day);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

/** A month as YYYY-MM; anything else falls back to `fallback`. */
export const parseMonth = (value: string | null, fallback: string) => (value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : fallback);

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

/** The weeks (Monday first) covering a month, each day as YYYY-MM-DD. */
export function monthGrid(month: string): string[][] {
  const mondayIndex = (day: string) => (new Date(utc(day)).getUTCDay() + 6) % 7; // Monday = 0
  const first = `${month}-01`;
  const last = addDays(`${shiftMonth(month, 1)}-01`, -1);
  const start = addDays(first, -mondayIndex(first));
  const end = addDays(last, 6 - mondayIndex(last));
  const weeks: string[][] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) {
    if (mondayIndex(day) === 0) weeks.push([]);
    weeks[weeks.length - 1].push(day);
  }
  return weeks;
}

// --- filters ------------------------------------------------------------------------------

export interface Filters {
  sources: Source[];
  types: ItemType[];
  statuses: Status[];
  areas?: string[];
  q: string;
  unconfirmed: boolean;
}

/** Filters from the query string; unknown values are dropped. Empty means "all". */
export function filtersFrom(params: URLSearchParams): Filters {
  const pick = <T extends string>(key: string, list: readonly T[]) => [...new Set(params.getAll(key).filter((v): v is T => oneOf(list, v)))];
  const areas = [...new Set(params.getAll("area").filter((v) => AREA_ID.test(v)))].slice(0, 20);
  return {
    ...(areas.length > 0 ? { areas } : {}),
    sources: pick("source", SOURCES),
    types: pick("type", TYPES),
    statuses: pick("status", STATUSES),
    q: (params.get("q") ?? "").trim().slice(0, 100),
    unconfirmed: params.get("unconfirmed") === "1",
  };
}

/** The filters as a query string, for links that keep them; `extra` adds other keys. */
export function filterQuery(f: Filters, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  for (const s of f.sources) p.append("source", s);
  for (const t of f.types) p.append("type", t);
  for (const s of f.statuses) p.append("status", s);
  for (const a of f.areas ?? []) p.append("area", a);
  if (f.q) p.set("q", f.q);
  if (f.unconfirmed) p.set("unconfirmed", "1");
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** SQL for "one of these columns contains the bound text", ignoring case. Not LIKE: D1 refuses a pattern over 50 bytes. */
export const containsSql = (...columns: string[]) => `EXISTS (SELECT 1 FROM (SELECT lower(?) AS q) WHERE ${columns.map((c) => `instr(lower(${c}), q) > 0`).join(" OR ")})`;

/** A SQL WHERE clause (always valid, "1 = 1" when empty) and its bind values. */
export function filterWhere(f: Filters, alias = ""): { sql: string; binds: (string | number)[] } {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  const parts: string[] = [];
  const binds: (string | number)[] = [];
  const inList = (name: string, values: readonly string[]) => {
    if (values.length === 0) return;
    // One bound value for the whole list: D1 allows 100 in a statement.
    parts.push(`${col(name)} IN (SELECT value FROM json_each(?))`);
    binds.push(JSON.stringify(values));
  };
  inList("source", f.sources);
  inList("type", f.types);
  inList("status", f.statuses);
  inList("area", f.areas ?? []);
  if (f.unconfirmed) parts.push(`${col("unconfirmed")} = 1`);
  if (f.q) {
    parts.push(containsSql(col("title"), col("organization"), col("details"), col("next_action")));
    binds.push(f.q);
  }
  return { sql: parts.length > 0 ? parts.join(" AND ") : "1 = 1", binds };
}

// --- the edit form -------------------------------------------------------------------------

/** An item from the dashboard's edit form. Errors name the field. */
export function itemFromForm(form: FormData): ItemInput {
  const get = (key: string) => String(form.get(key) ?? "");
  const title = get("title").trim().slice(0, 300);
  if (!title) throw new Invalid("Give the item a title.");
  const type = get("type");
  const status = get("status");
  const priority = get("priority");
  if (!oneOf(TYPES, type)) throw new Invalid(`Pick a type; received "${type}".`);
  if (!oneOf(STATUSES, status)) throw new Invalid(`Pick a status; received "${status}".`);
  if (!oneOf(PRIORITIES, priority)) throw new Invalid(`Pick a priority; received "${priority}".`);
  const details = get("details").trim().slice(0, 8000);
  const links = get("links")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    type,
    title,
    organization: get("organization").trim().slice(0, 300),
    status,
    priority,
    deadline: isoDay(get("deadline"), "Deadline"),
    submitted: isoDay(get("submitted"), "Submitted"),
    decision: isoDay(get("decision"), "Decision"),
    event: isoDay(get("event"), "Event"),
    details,
    next_action: get("next_action").trim().slice(0, 1000),
    links: cleanLinks(links, "Links"),
    source_chat: get("source_chat").trim().slice(0, 300),
    unconfirmed: form.get("unconfirmed") ? 1 : 0,
    ...(form.has("area") ? { area: get("area") } : {}),
  };
}

// --- phase 2 forms --------------------------------------------------------------------------

const field = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const pickFrom = <T extends string>(list: readonly T[], value: string, what: string): T => {
  if (!oneOf(list, value)) throw new Invalid(`Pick ${what}; received "${value}".`);
  return value;
};

export function stageFromForm(form: FormData): Stage {
  return pickFrom(STAGES, field(form, "stage"), "a stage");
}

export function cellFromForm(form: FormData): { requirement: Requirement; status: CellStatus; note: string; file_id?: number | null } {
  const file = form.has("file") ? field(form, "file") : undefined;
  if (file && !/^[1-9]\d*$/.test(file)) throw new Invalid("Pick a version.");
  return {
    ...(file === undefined ? {} : { file_id: file === "" ? null : Number(file) }),
    requirement: pickFrom(REQUIREMENTS, field(form, "requirement"), "whether it is required"),
    status: pickFrom(CELL_STATUSES, field(form, "status"), "a document status"),
    note: field(form, "note").slice(0, 500),
  };
}

/** A letter's fields from a form; only the fields present in the form are returned. */
export function letterFromForm(form: FormData): Partial<{ status: LetterStatus; due: string | null; requested_on: string | null; reminded_on: string | null; submitted_on: string | null; note: string }> {
  const out: ReturnType<typeof letterFromForm> = {};
  if (form.has("status")) out.status = pickFrom(LETTER_STATUSES, field(form, "status"), "a letter status");
  for (const [key, label] of [["due", "Due"], ["requested_on", "Requested"], ["reminded_on", "Reminded"], ["submitted_on", "Submitted"]] as const) {
    if (form.has(key)) out[key] = isoDay(field(form, key), label);
  }
  if (form.has("note")) out.note = field(form, "note").slice(0, 1000);
  return out;
}

export function touchFromForm(form: FormData, today: string): { day: string; channel: Channel; direction: "out" | "in"; summary: string } {
  const direction = field(form, "direction");
  if (direction !== "out" && direction !== "in") throw new Invalid("Say whether you wrote to them or heard from them.");
  return {
    day: isoDay(field(form, "day"), "Day") ?? today,
    channel: pickFrom(CHANNELS, field(form, "channel") || "email", "a channel"),
    direction,
    summary: field(form, "summary").slice(0, 1000),
  };
}

export function firmFromForm(form: FormData): { name: string; app_limit: number | null; used_outside: number; sponsorship: Sponsorship; notes: string } {
  const name = field(form, "name").slice(0, 200);
  if (!name) throw new Invalid("Give the firm a name.");
  const count = (key: string, label: string, empty: number | null) => {
    const raw = field(form, key);
    if (raw === "") return empty;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 99) throw new Invalid(`${label} must be a whole number from 0 to 99.`);
    return n;
  };
  return {
    name,
    app_limit: count("app_limit", "The limit", null),
    used_outside: count("used_outside", "Applications outside HQ", 0) ?? 0,
    sponsorship: pickFrom(SPONSORSHIP, field(form, "sponsorship") || "unknown", "a sponsorship answer"),
    notes: field(form, "notes").slice(0, 2000),
  };
}

export function contactInfoFromForm(form: FormData): { email: string; linkedin: string; connection: string } {
  const email = field(form, "email").slice(0, 200);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Invalid(`"${email}" doesn't look like an email address.`);
  const linkedin = field(form, "linkedin").slice(0, 300);
  if (linkedin && !/^https:\/\//i.test(linkedin)) throw new Invalid("The LinkedIn address must start with https://.");
  return { email, linkedin, connection: field(form, "connection").slice(0, 200) };
}

export function statusFromForm(form: FormData): Status {
  const status = String(form.get("status") ?? "");
  if (!oneOf(STATUSES, status)) throw new Invalid(`Pick a status; received "${status}".`);
  return status;
}
