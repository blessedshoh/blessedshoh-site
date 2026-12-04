// The HQ connector's tools: what Claude can read and change in HQ. Each tool returns plain
// text with HQ ids and links. The write tools go through the same functions as the HQ pages,
// so the same rules and the same change log apply. There is deliberately no delete tool.

import { z } from "zod";

import { HQ_BASE, SECTIONS, buildDigest } from "../../hub/src/lib/hq-digest.ts";
import { getItem, linksOf, listItems, saveItem, type HqItem } from "../../hub/src/lib/hq-db.ts";
import { contactState, firms, logTouch, saveCell, saveFirm, saveLetter, setStage, touches } from "../../hub/src/lib/hq-track.ts";
import { applyUpdate, parseUpdate, previewUpdate, updateSummary } from "../../hub/src/lib/hq-update.ts";
import {
  CELL_STATUSES,
  CHANNELS,
  LETTER_STATUSES,
  PRIORITIES,
  REQUIREMENTS,
  SOURCES,
  SPONSORSHIP,
  STAGES,
  STATUSES,
  TYPES,
  countdown,
  followUpState,
  isoDay,
  itemFromForm,
  todayIn,
  type CellStatus,
  type ItemInput,
  type Requirement,
  type Source,
} from "../../hub/src/lib/hq.ts";
import { Invalid } from "../../hub/src/lib/validate.ts";

export { Invalid };

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  /** True for tools that change HQ. */
  write: boolean;
  run(args: Record<string, unknown>): Promise<string>;
}

function tool<S extends z.ZodRawShape>(def: { name: string; title: string; description: string; input: S; write: boolean; run: (args: z.infer<z.ZodObject<S>>) => Promise<string> }): ToolDef {
  return def as unknown as ToolDef;
}

/** Checks the arguments against the tool's schema, then runs it. */
export async function callTool(defs: ToolDef[], name: string, args: unknown): Promise<string> {
  const def = defs.find((d) => d.name === name);
  if (!def) throw new Invalid(`There is no tool called ${name}.`);
  const parsed = z.object(def.input).safeParse(args ?? {});
  if (!parsed.success) throw new Invalid(parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  return def.run(parsed.data);
}

const link = (id: number) => `${HQ_BASE}/admin/hq/items/${id}`;

// --- references ------------------------------------------------------------------------------

const ref = z.union([z.number().int().positive(), z.string().min(1).max(120)]).describe("The item's HQ id (a number, like 92) or its export id (like app-example-bank-analyst)");
const sourceHint = z.enum(SOURCES).optional().describe("Only needed when the same export id exists in both masters and career");
const day = z.string().nullable().optional().describe("A date as YYYY-MM-DD; null or empty clears it");

/** An HQ id from a number or an export id; an export id in two sources needs `source`. */
async function resolve(db: D1Database, value: string | number, source?: Source): Promise<HqItem> {
  const text = String(value).trim().replace(/^#/, "");
  if (/^\d+$/.test(text)) {
    const found = await getItem(db, Number(text));
    if (!found) throw new Invalid(`There is no item #${text} in HQ.`);
    return found.item;
  }
  const { results } = await db
    .prepare(`SELECT * FROM hq_items WHERE ext_id = ?${source ? " AND source = ?" : ""} ORDER BY source`)
    .bind(...(source ? [text, source] : [text]))
    .all<HqItem>();
  if (results.length === 0) throw new Invalid(`There is no item "${text}"${source ? ` in ${source}` : ""} in HQ. Search with hq_search first.`);
  if (results.length > 1) throw new Invalid(`"${text}" is in more than one source: ${results.map((r) => `#${r.id} (${r.source})`).join(", ")}. Use the HQ id or give source.`);
  return results[0];
}

// --- formatting --------------------------------------------------------------------------------

function line(it: HqItem, today: string): string {
  const due = it.deadline ? ` · due ${it.deadline} (${countdown(today, it.deadline)})` : "";
  return `#${it.id} ${it.title}${it.organization ? ` — ${it.organization}` : ""} [${it.type}, ${it.status}${it.priority === "high" ? ", high priority" : ""}]${due} · ${it.source}:${it.ext_id}`;
}

async function describe(db: D1Database, id: number, today: string): Promise<string> {
  const found = await getItem(db, id);
  if (!found) throw new Invalid(`There is no item #${id} in HQ.`);
  const { item: it, related } = found;
  const out = [
    `#${it.id} ${it.title}`,
    `Type: ${it.type} · Status: ${it.status} · Priority: ${it.priority} · Source: ${it.source} (export id ${it.ext_id})`,
  ];
  if (it.organization) out.push(`Organization: ${it.organization}`);
  for (const k of ["deadline", "submitted", "decision", "event"] as const) {
    if (it[k]) out.push(`${k[0].toUpperCase()}${k.slice(1)}: ${it[k]}${k === "deadline" || k === "event" ? ` (${countdown(today, it[k]!)})` : ""}`);
  }
  if (it.next_action) out.push(`Next action: ${it.next_action}`);
  if (it.details) out.push(`Details: ${it.details}`);
  const links = linksOf(it);
  if (links.length > 0) out.push(`Links: ${links.join(" ")}`);
  if (it.unconfirmed) out.push("Something in the details is UNCONFIRMED.");
  if (related.length > 0) out.push(`Related: ${related.map((r) => `#${r.id} ${r.title} (${r.type}, ${r.status})`).join("; ")}`);

  if (it.type === "contact") {
    const c = await contactState(db, id);
    if (c) {
      const fu = followUpState(c, today);
      out.push(
        `Networking: stage ${c.stage}${c.follow_up ? `, follow up on ${c.follow_up}` : ""}${fu === "due" ? " (due now)" : fu === "quiet" ? " (followed up once with no reply: stop and mark no_reply)" : ""}, ${c.follow_ups_sent} follow-up(s) sent${c.is_referee ? ", referee" : ""}`,
      );
      if (c.email || c.linkedin || c.connection) out.push(`Contact: ${[c.email, c.linkedin, c.connection].filter(Boolean).join(" · ")}`);
    }
    const t = await touches(db, id);
    if (t.length > 0) out.push(`Touches: ${t.slice(0, 10).map((x) => `${x.day} ${x.direction === "out" ? "wrote" : "heard back"} (${x.channel})${x.summary ? `: ${x.summary}` : ""}`).join("; ")}`);
  }
  const { results: letters } = await db
    .prepare(
      `SELECT l.status, l.due, r.id AS rid, r.title AS referee, a.id AS aid, a.title AS app FROM hq_letters l
       JOIN hq_items r ON r.id = l.referee_id JOIN hq_items a ON a.id = l.app_id WHERE l.referee_id = ?1 OR l.app_id = ?1 ORDER BY a.title`,
    )
    .bind(id)
    .all<{ status: string; due: string | null; rid: number; referee: string; aid: number; app: string }>();
  if (letters.length > 0) out.push(`Letters: ${letters.map((l) => `#${l.rid} ${l.referee} for #${l.aid} ${l.app}: ${l.status}${l.due ? `, due ${l.due}` : ""}`).join("; ")}`);
  const { results: cells } = await db
    .prepare(
      `SELECT c.requirement, c.status, d.id AS did, d.title AS doc, a.id AS aid, a.title AS app FROM hq_requirements c
       JOIN hq_items d ON d.id = c.doc_id JOIN hq_items a ON a.id = c.app_id WHERE c.doc_id = ?1 OR c.app_id = ?1 ORDER BY d.title`,
    )
    .bind(id)
    .all<{ requirement: string; status: string; did: number; doc: string; aid: number; app: string }>();
  if (cells.length > 0) out.push(`Checklist: ${cells.map((c) => `#${c.did} ${c.doc} for #${c.aid} ${c.app}: ${c.requirement}, ${c.status}`).join("; ")}`);
  if (it.type === "application" && it.organization) {
    const f = (await firms(db)).find((x) => x.name.toLowerCase() === it.organization.trim().toLowerCase());
    if (f) out.push(`Firm ${f.name}: ${f.used} used of ${f.app_limit ?? "no limit"}${f.flag === "last" ? " (one slot left)" : f.flag === "full" ? " (no slots left)" : ""}`);
  }
  out.push(`Open in HQ: ${link(id)}`);
  return out.join("\n");
}

/** An HqItem as the edit form's fields, so a change can go through itemFromForm's checks. */
function asForm(it: HqItem, change: Record<string, unknown>): FormData {
  const form = new FormData();
  const pick = (k: string, current: string | null) => {
    const v = k in change && change[k] !== undefined ? change[k] : current;
    form.set(k, v === null || v === undefined ? "" : String(v));
  };
  for (const k of ["type", "title", "organization", "status", "priority", "details", "next_action", "source_chat"] as const) pick(k, it[k]);
  for (const k of ["deadline", "submitted", "decision", "event"] as const) pick(k, it[k]);
  const links = change.links !== undefined ? (change.links as string[]) : linksOf(it);
  form.set("links", links.join("\n"));
  const details = String(form.get("details"));
  if (change.details !== undefined ? /\bUNCONFIRMED\b/.test(details) : it.unconfirmed) form.set("unconfirmed", "1");
  return form;
}

// --- the tools -----------------------------------------------------------------------------------

export function toolDefs(db: D1Database, who = "claude-connector"): ToolDef[] {
  const today = () => todayIn();
  const itemFields = {
    organization: z.string().max(300).optional(),
    priority: z.enum(PRIORITIES).optional(),
    deadline: day,
    submitted: day,
    decision: day,
    event: day,
    details: z.string().max(8000).optional().describe("Free text; write UNCONFIRMED in it when a fact isn't confirmed"),
    next_action: z.string().max(1000).optional(),
    links: z.array(z.string()).optional().describe("Web addresses (https://); replaces the item's list"),
    source_chat: z.string().max(300).optional(),
  };

  return [
    tool({
      name: "hq_today",
      title: "Today in HQ",
      description: "What needs attention today: overdue items, deadlines in the next 14 days, follow-ups due, letters, tests waiting, last application slots and contacts gone quiet. Start here.",
      input: {},
      write: false,
      async run() {
        const d = await buildDigest(db, today());
        const out = [`HQ for ${d.today} (Shanghai)`];
        for (const [key, label] of SECTIONS) {
          if (d[key].length === 0) continue;
          out.push("", `${label}:`);
          for (const e of d[key]) out.push(`- ${e.id ? `#${e.id} ` : ""}${e.title}${e.organization ? ` (${e.organization})` : ""}: ${e.note}`);
        }
        if (d.sunday) out.push("", "Sunday: time for the weekly review of the board.");
        if (out.length === 1) out.push("Nothing is overdue, due soon or waiting.");
        out.push("", `${HQ_BASE}/admin/hq/today`);
        return out.join("\n");
      },
    }),

    tool({
      name: "hq_search",
      title: "Search HQ",
      description: "Find items by words in the title, organization, details or next action, optionally filtered by type, status and source. Returns ids to use with the other tools.",
      input: {
        query: z.string().max(100).optional().describe("Words to look for; empty lists everything that matches the filters"),
        types: z.array(z.enum(TYPES)).optional(),
        statuses: z.array(z.enum(STATUSES)).optional(),
        source: z.enum(SOURCES).optional(),
        limit: z.number().int().min(1).max(100).optional().describe("At most this many (default 25)"),
      },
      write: false,
      async run(a) {
        const all = await listItems(db, { q: a.query?.trim() ?? "", types: a.types ?? [], statuses: a.statuses ?? [], sources: a.source ? [a.source] : [], unconfirmed: false });
        if (all.length === 0) return "Nothing in HQ matches.";
        const limit = a.limit ?? 25;
        const t = today();
        return [...all.slice(0, limit).map((it) => line(it, t)), all.length > limit ? `…and ${all.length - limit} more; narrow the search.` : ""].filter(Boolean).join("\n");
      },
    }),

    tool({
      name: "hq_get",
      title: "Read an HQ item",
      description: "Everything about one item: its fields, related items, and for contacts the networking stage and touches; letters, checklist cells and firm slots where they apply.",
      input: { item: ref, source: sourceHint },
      write: false,
      async run(a) {
        const it = await resolve(db, a.item, a.source);
        return describe(db, it.id, today());
      },
    }),

    tool({
      name: "hq_firms",
      title: "Firm application limits",
      description: "Each firm's application limit, how many are used, and how many are being prepared.",
      input: {},
      write: false,
      async run() {
        const list = await firms(db);
        if (list.length === 0) return "No firm limits in HQ yet.";
        return list
          .map((f) => `${f.name}: ${f.used} used of ${f.app_limit ?? "no limit"}${f.left !== null ? `, ${Math.max(f.left, 0)} left` : ""}, ${f.open} being prepared${f.flag === "last" ? " (LAST SLOT)" : f.flag === "full" ? " (FULL)" : ""} · sponsorship ${f.sponsorship}${f.notes ? ` · ${f.notes}` : ""}`)
          .join("\n");
      },
    }),

    tool({
      name: "hq_add_item",
      title: "Add an HQ item",
      description: "Add a new item (an application, contact, task, deadline and so on). Search first so you don't add a duplicate.",
      input: { type: z.enum(TYPES), title: z.string().min(1).max(300), status: z.enum(STATUSES), ...itemFields },
      write: true,
      async run(a) {
        const form = new FormData();
        for (const [k, v] of Object.entries(a)) if (v !== undefined && v !== null && k !== "links") form.set(k, String(v));
        form.set("priority", a.priority ?? "medium");
        form.set("links", (a.links ?? []).join("\n"));
        if (/\bUNCONFIRMED\b/.test(a.details ?? "")) form.set("unconfirmed", "1");
        const input: ItemInput = itemFromForm(form);
        const id = await saveItem(db, who, null, input);
        return `Added #${id} "${input.title}" (${input.type}, ${input.status}): ${link(id)}`;
      },
    }),

    tool({
      name: "hq_update_item",
      title: "Change an HQ item",
      description: "Change some fields of an item; fields you leave out stay as they are. To change a status, set status.",
      input: {
        item: ref,
        source: sourceHint,
        type: z.enum(TYPES).optional(),
        title: z.string().min(1).max(300).optional(),
        status: z.enum(STATUSES).optional(),
        ...itemFields,
      },
      write: true,
      async run(a) {
        const it = await resolve(db, a.item, a.source);
        const { item: _item, source: _source, ...change } = a;
        const changed = Object.keys(change).filter((k) => change[k as keyof typeof change] !== undefined);
        if (changed.length === 0) return `Nothing to change on #${it.id}.`;
        const input = itemFromForm(asForm(it, change));
        await saveItem(db, who, it.id, input);
        return `Updated #${it.id} "${input.title}" (${changed.join(", ")}): ${link(it.id)}`;
      },
    }),

    tool({
      name: "hq_log_touch",
      title: "Log a message or chat with a contact",
      description: "Record that the owner wrote to a contact (direction out) or heard back (direction in). HQ sets the follow-up itself: a week after writing, one follow-up, then stop.",
      input: {
        contact: ref,
        source: sourceHint,
        direction: z.enum(["out", "in"]),
        channel: z.enum(CHANNELS).optional().describe("Default email"),
        day: z.string().optional().describe("YYYY-MM-DD; default today in Shanghai"),
        summary: z.string().max(1000).optional(),
      },
      write: true,
      async run(a) {
        const it = await resolve(db, a.contact, a.source);
        const s = await logTouch(db, who, it.id, { day: isoDay(a.day ?? "", "day") ?? today(), channel: a.channel ?? "email", direction: a.direction, summary: a.summary ?? "" });
        return `Logged for #${it.id} ${it.title}. Stage now ${s.stage}${s.follow_up ? `; follow up on ${s.follow_up}` : ""}.`;
      },
    }),

    tool({
      name: "hq_set_stage",
      title: "Set a contact's networking stage",
      description: "Move a contact to a networking stage, such as chat_booked after a call is arranged or no_reply after one follow-up with no answer.",
      input: { contact: ref, source: sourceHint, stage: z.enum(STAGES) },
      write: true,
      async run(a) {
        const it = await resolve(db, a.contact, a.source);
        await setStage(db, who, it.id, a.stage);
        return `#${it.id} ${it.title} is now at stage ${a.stage}.`;
      },
    }),

    tool({
      name: "hq_set_letter",
      title: "Track a recommendation letter",
      description: "Create or change the letter a referee (a contact) writes for an application, program or scholarship. Only the fields given change.",
      input: {
        referee: ref,
        app: ref,
        status: z.enum(LETTER_STATUSES).optional(),
        due: day,
        requested_on: day,
        reminded_on: day,
        submitted_on: day,
        note: z.string().max(1000).optional(),
      },
      write: true,
      async run(a) {
        const r = await resolve(db, a.referee);
        const app = await resolve(db, a.app);
        const patch: Record<string, string | null> = {};
        for (const k of ["due", "requested_on", "reminded_on", "submitted_on"] as const) if (a[k] !== undefined) patch[k] = isoDay(a[k] ?? "", k);
        if (a.status) patch.status = a.status;
        if (a.note !== undefined) patch.note = a.note;
        await saveLetter(db, who, r.id, app.id, patch);
        return `Letter from #${r.id} ${r.title} for #${app.id} ${app.title} saved${a.status ? `: ${a.status}` : ""}.`;
      },
    }),

    tool({
      name: "hq_set_requirement",
      title: "Update the document checklist",
      description: "Set whether a document (an item of type document) is needed for an application, program or scholarship, and how far along it is. Only the fields given change.",
      input: { doc: ref, app: ref, requirement: z.enum(REQUIREMENTS).optional(), status: z.enum(CELL_STATUSES).optional(), note: z.string().max(500).optional() },
      write: true,
      async run(a) {
        const doc = await resolve(db, a.doc);
        const app = await resolve(db, a.app);
        const was = await db
          .prepare("SELECT requirement, status, note FROM hq_requirements WHERE doc_id = ? AND app_id = ?")
          .bind(doc.id, app.id)
          .first<{ requirement: Requirement; status: CellStatus; note: string }>();
        const cell = { requirement: a.requirement ?? was?.requirement ?? "required", status: a.status ?? was?.status ?? "missing", note: a.note ?? was?.note ?? "" };
        await saveCell(db, who, doc.id, app.id, cell);
        return `Checklist: #${doc.id} ${doc.title} for #${app.id} ${app.title} is ${cell.requirement.replace("_", " ")}, ${cell.status}.`;
      },
    }),

    tool({
      name: "hq_set_firm",
      title: "Set a firm's application limit",
      description: "Record how many applications a firm accepts per cycle, applications made outside HQ, and visa sponsorship. Only the fields given change. The name should match the organization on its applications.",
      input: {
        name: z.string().min(1).max(200),
        app_limit: z.number().int().min(0).max(99).nullable().optional().describe("null for no limit"),
        used_outside: z.number().int().min(0).max(99).optional(),
        sponsorship: z.enum(SPONSORSHIP).optional(),
        notes: z.string().max(2000).optional(),
      },
      write: true,
      async run(a) {
        const was = await db
          .prepare("SELECT name, app_limit, used_outside, sponsorship, notes FROM hq_firms WHERE name = ? COLLATE NOCASE")
          .bind(a.name.trim())
          .first<{ name: string; app_limit: number | null; used_outside: number; sponsorship: (typeof SPONSORSHIP)[number]; notes: string }>();
        const firm = {
          name: was?.name ?? a.name.trim(),
          app_limit: a.app_limit !== undefined ? a.app_limit : (was?.app_limit ?? null),
          used_outside: a.used_outside ?? was?.used_outside ?? 0,
          sponsorship: a.sponsorship ?? was?.sponsorship ?? "unknown",
          notes: a.notes ?? was?.notes ?? "",
        };
        await saveFirm(db, who, firm);
        const f = (await firms(db)).find((x) => x.name.toLowerCase() === firm.name.toLowerCase());
        return `${firm.name}: limit ${firm.app_limit ?? "none"}${f ? `, ${f.used} used${f.flag === "last" ? " (one slot left)" : f.flag === "full" ? " (full)" : ""}` : ""}.`;
      },
    }),

    tool({
      name: "hq_apply_update",
      title: "Apply an HQ update block",
      description:
        'Apply a whole HQ update block ({"hq_update": 1, ...}), the same format as the Import page. Set check_only to see what it would do first. It changes only what it names and never deletes anything; any problem and nothing is written.',
      input: {
        block: z.string().min(2).max(200_000).describe("The update block's JSON (or a reply containing it in a ```json block)"),
        check_only: z.boolean().optional(),
      },
      write: true,
      async run(a) {
        const u = parseUpdate(a.block);
        if (a.check_only) {
          const p = await previewUpdate(db, u);
          const head = `Would apply: ${updateSummary(p)}.`;
          const items = [...p.added.map((x) => `new ${x}`), ...p.changed.map((x) => `change ${x}`)];
          const problems = p.problems.length > 0 ? `\nProblems (nothing would be written):\n- ${p.problems.join("\n- ")}` : "";
          return [head, ...items].join("\n") + problems;
        }
        return `Applied: ${updateSummary(await applyUpdate(db, who, u))}.`;
      },
    }),
  ];
}
