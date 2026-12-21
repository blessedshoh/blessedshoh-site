// The areas of life HQ covers, each with a goal and a status Claude keeps up to date, and the
// journal of what happened in them. Adding an area needs no code.

import { mustBeArea, upcomingDates, type DateEntry } from "./hq-db.ts";
import { record } from "./hq-history.ts";
import { AREA_ID, BOARD_DEFAULT_TYPES, OPEN_STATUSES, addDays, containsSql, dayMonth, daysBetween, isoDay, oneOf, shanghaiDay, todayIn } from "./hq.ts";
import { Invalid } from "./validate.ts";

export const MOODS = ["good", "steady", "stuck", "waiting", "unset"] as const;
export type Mood = (typeof MOODS)[number];

export interface Area {
  id: string;
  name: string;
  position: number;
  goal: string;
  /** Where things stand, in a sentence. */
  status_line: string;
  mood: Mood;
  /** When the status sentence was last set, in UTC. */
  status_at: string | null;
  archived: number;
}

/** Ids that are already addresses under /admin/hq (or will be), so no area can take them. */
const RESERVED = new Set([
  "home", "today", "board", "calendar", "items", "documents", "files", "referees", "contacts", "firms", "import", "recent", "pages", "timeline", "me", "new",
]);

function limited(value: string, max: number, what: string): string {
  const s = value.trim();
  if (s.length > max) throw new Invalid(`${what} must be ${max.toLocaleString("en-US")} characters or fewer.`);
  return s;
}

export async function listAreas(db: D1Database, all = false): Promise<Area[]> {
  const { results } = await db.prepare(`SELECT * FROM hq_areas ${all ? "" : "WHERE archived = 0"} ORDER BY position, name`).all<Area>();
  return results;
}

/** Adds an area and its notes page. Its id, and so its address, comes from the name. */
export async function addArea(db: D1Database, who: string, name: string): Promise<string> {
  const title = limited(name, 60, "The name");
  const id = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (!AREA_ID.test(id)) throw new Invalid("Give the area a name that starts with a letter from A to Z.");
  if (RESERVED.has(id)) throw new Invalid(`"${title}" is already the name of a page in HQ. Pick another name.`);
  if (await db.prepare("SELECT 1 FROM hq_areas WHERE id = ?").bind(id).first()) throw new Invalid(`There is already an area called "${id}".`);
  await record(db, who, `Added the area "${title}"`, [
    db.prepare("INSERT INTO hq_areas (id, name, position) SELECT ?, ?, COALESCE(MAX(position), 0) + 1 FROM hq_areas").bind(id, title),
    db.prepare("INSERT INTO hq_pages (slug, area, title) VALUES (?1, ?1, ?2)").bind(id, `${title} notes`),
  ]);
  return id;
}

export interface AreaPatch {
  name?: string;
  goal?: string;
  status_line?: string;
  mood?: Mood;
  archived?: boolean;
}

/** Changes the fields given. Only a new sentence dates the status: a mood alone would make an old one look current. */
export async function setArea(db: D1Database, who: string, id: string, patch: AreaPatch): Promise<void> {
  const now = await db.prepare("SELECT * FROM hq_areas WHERE id = ?").bind(id).first<Area>();
  if (!now) throw new Invalid(`There is no area "${id}" in HQ.`);
  const set: Record<string, string | number> = {};
  const did: string[] = [];
  if (patch.name !== undefined) {
    set.name = limited(patch.name, 60, "The name");
    if (!set.name) throw new Invalid("Give the area a name.");
    did.push(`renamed to "${set.name}"`);
  }
  if (patch.goal !== undefined) {
    set.goal = limited(patch.goal, 500, "The goal");
    did.push("goal");
  }
  if (patch.mood !== undefined && !oneOf(MOODS, patch.mood)) throw new Invalid(`The mood must be one of ${MOODS.join(", ")}.`);
  if (patch.status_line !== undefined) {
    set.status_line = limited(patch.status_line, 300, "The status");
    did.push(`status "${set.status_line}"`);
  }
  if (patch.mood !== undefined) {
    set.mood = patch.mood;
    did.push(`mood ${patch.mood}`);
  }
  if (patch.archived !== undefined) {
    if (id === "career" && patch.archived) throw new Invalid("Career can't be archived: new items start there.");
    set.archived = patch.archived ? 1 : 0;
    did.push(patch.archived ? "archived" : "brought back");
  }
  const cols = Object.keys(set);
  if (cols.length === 0) throw new Invalid("Nothing to change: give a status, a mood or a goal.");
  const dated = patch.status_line !== undefined ? ", status_at = datetime('now')" : "";
  await record(db, who, `${now.name}: ${did.join(", ")}`, [
    db.prepare(`UPDATE hq_areas SET ${cols.map((c) => `${c} = ?`).join(", ")}${dated} WHERE id = ?`).bind(...cols.map((c) => set[c]), id),
    ...(set.name ? [db.prepare("UPDATE hq_pages SET title = ? WHERE slug = ?").bind(`${set.name} notes`, id)] : []),
  ]);
}

// --- the journal ----------------------------------------------------------------------------------

export interface JournalEntry {
  id: number;
  day: string;
  area: string;
  text: string;
  milestone: number;
  item_id: number | null;
  who: string;
}

// Summaries go into the weekly email, so they never carry the entry's text.
const kind = (milestone: boolean) => (milestone ? "milestone" : "journal entry");

/** Adds an entry. A day ahead is allowed only for a milestone, something planned. */
export async function addJournal(
  db: D1Database,
  who: string,
  p: { area: string; text: string; day: string; milestone: boolean; item_id?: number | null },
  today = todayIn(),
): Promise<number> {
  const area = await mustBeArea(db, p.area);
  const text = limited(p.text, 2000, "The text");
  if (!text) throw new Invalid("Give the entry some text.");
  const day = isoDay(p.day, "Day") ?? today;
  if (day > today && !p.milestone) throw new Invalid("A day in the future needs to be a milestone.");
  if (p.item_id != null && !(await db.prepare("SELECT 1 FROM hq_items WHERE id = ?").bind(p.item_id).first())) throw new Invalid(`There is no item #${p.item_id} in HQ.`);
  const [added] = await record(db, who, `Added a ${kind(p.milestone)} to ${area.name}`, [
    db
      .prepare("INSERT INTO hq_journal (day, area, text, milestone, item_id, who) VALUES (?, ?, ?, ?, ?, ?) RETURNING id")
      .bind(day, area.id, text, p.milestone ? 1 : 0, p.item_id ?? null, who),
  ]);
  return Number((added.results[0] as { id: number }).id);
}

export async function deleteJournal(db: D1Database, who: string, id: number): Promise<void> {
  const row = await db
    .prepare("SELECT a.name, j.milestone FROM hq_journal j JOIN hq_areas a ON a.id = j.area WHERE j.id = ?")
    .bind(id)
    .first<{ name: string; milestone: number }>();
  if (!row) return;
  await record(db, who, `Removed a ${kind(row.milestone === 1)} from ${row.name}`, [db.prepare("DELETE FROM hq_journal WHERE id = ?").bind(id)]);
}

/** Entries, newest day first. */
export async function listJournal(db: D1Database, opts: { area?: string; q?: string; limit?: number } = {}): Promise<JournalEntry[]> {
  const where = ["1 = 1"];
  const binds: (string | number)[] = [];
  if (opts.area) {
    where.push("area = ?");
    binds.push(opts.area);
  }
  if (opts.q) {
    where.push(containsSql("text"));
    binds.push(opts.q);
  }
  const { results } = await db
    .prepare(`SELECT id, day, area, text, milestone, item_id, who FROM hq_journal WHERE ${where.join(" AND ")} ORDER BY day DESC, id DESC LIMIT ?`)
    .bind(...binds, opts.limit ?? 20)
    .all<JournalEntry>();
  return results;
}

// --- the front page -----------------------------------------------------------------------------------

export interface AreaCard extends Area {
  /** Days since the status was set, or null when it never was. */
  ageDays: number | null;
  /** No status, or one more than 30 days old. */
  old: boolean;
  /** What HQ can count for itself, so it is always current. */
  facts: string;
}

const STATUS_DAYS = 30;
const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", "); // fixed lists only, never user input
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function areaCards(db: D1Database, today: string): Promise<AreaCard[]> {
  const month = `${today.slice(0, 7)}-01`;
  const [areas, pipeline, next, people, journal] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT * FROM hq_areas WHERE archived = 0 ORDER BY position, name"),
    db.prepare(
      `SELECT SUM(status = 'submitted') AS waiting, SUM(status IN ('test', 'interview')) AS interviews, SUM(status = 'offer') AS offers
       FROM hq_items WHERE area = 'career' AND type IN (${list(BOARD_DEFAULT_TYPES)})`,
    ),
    // With MIN(), SQLite takes the other columns from the row holding the minimum.
    db
      .prepare(`SELECT area, title, MIN(deadline) AS day FROM hq_items WHERE type != 'contact' AND status IN (${list(OPEN_STATUSES)}) AND deadline >= ? GROUP BY area`)
      .bind(today),
    db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM hq_items WHERE type = 'contact') AS contacts,
         (SELECT COUNT(DISTINCT item_id) FROM hq_touches WHERE day BETWEEN ? AND ?) AS spoken`,
      )
      .bind(month, today),
    db.prepare("SELECT area, SUM(milestone = 1 AND day >= ?) AS milestones, MAX(day) AS last FROM hq_journal WHERE day <= ? GROUP BY area").bind(month, today),
  ]);
  const { waiting, interviews, offers } = pipeline.results[0] as { waiting: number | null; interviews: number | null; offers: number | null };
  const { contacts, spoken } = people.results[0] as { contacts: number; spoken: number };
  const nextOf = new Map((next.results as unknown as { area: string; title: string; day: string }[]).map((r) => [r.area, `next: ${r.title}, ${dayMonth(r.day, today)}`]));
  const journalOf = new Map((journal.results as unknown as { area: string; milestones: number; last: string }[]).map((r) => [r.area, r]));

  return (areas.results as unknown as Area[]).map((a) => {
    const j = journalOf.get(a.id);
    const last = j && `last entry ${dayMonth(j.last, today)}`;
    const parts =
      a.id === "career"
        ? [waiting && `${waiting} waiting`, interviews && plural(interviews, "interview"), offers && plural(offers, "offer"), nextOf.get(a.id)]
        : a.id === "people"
          ? [contacts && plural(contacts, "contact"), spoken && `${spoken} spoken to this month`, last]
          : [j?.milestones && `${plural(j.milestones, "milestone")} this month`, nextOf.get(a.id), last];
    const ageDays = a.status_at ? Math.max(0, daysBetween(shanghaiDay(a.status_at), today)) : null;
    return { ...a, ageDays, old: !a.status_line || ageDays === null || ageDays > STATUS_DAYS, facts: parts.filter(Boolean).join(" · ") || "nothing recorded yet" };
  });
}

/** What is coming in the next days, over every area. A contact's deadline is an old follow-up date, so it is left out. */
export async function nextDates(db: D1Database, today: string, days = 30): Promise<DateEntry[]> {
  const all = await upcomingDates(db, { sources: [], types: [], statuses: [], q: "", unconfirmed: false }, today, addDays(today, days));
  return all.filter((e) => !(e.type === "contact" && e.field === "deadline"));
}
