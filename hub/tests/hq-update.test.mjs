// Update blocks (the paste route and the connector's hq_apply_update) and the import page's
// preview of full exports.
import assert from "node:assert/strict";
import { test } from "node:test";

import { STAGES, STATUSES, TYPES, importSql, parseExport } from "../src/lib/hq.ts";
import { applyImport, applyUpdate, claudeInstructions, isUpdate, parseUpdate, previewImport, previewUpdate } from "../src/lib/hq-update.ts";
import { freshDb } from "./d1-shim.mjs";

const item = (id, over = {}) => ({ id, type: "application", title: `Title ${id}`, status: "in_progress", ...over });

function seeded(source, items, extra = {}) {
  const { raw, db } = extra.db ?? freshDb();
  raw.exec(importSql(parseExport(JSON.stringify({ source, items })), { overwrite: false, now: "2026-12-01 01:00:00" }));
  const row = (ext, src = source) => raw.prepare("SELECT * FROM hq_items WHERE ext_id = ? AND source = ?").get(ext, src);
  return { raw, db, row };
}
const update = (body) => parseUpdate(JSON.stringify({ hq_update: 1, source: "career", ...body }));

test("parseUpdate keeps only the fields given, takes dates flat or under dates, and reports every problem at once", () => {
  const u = update({ items: [{ id: "app-a", status: "submitted", submitted: "2026-12-04" }, { id: "app-b", dates: { deadline: "2026-12-20" } }] });
  assert.deepEqual(u.items[0].fields, { status: "submitted", submitted: "2026-12-04" });
  assert.deepEqual(u.items[1].fields, { deadline: "2026-12-20" });
  assert.throws(
    () => update({ items: [{ id: "Bad Id" }, { id: "app-c", status: "maybe" }, { id: "app-d", deadine: "2026-12-01" }], touches: [{ contact: "x", day: "2026-13-01", direction: "out" }] }),
    (e) => /4 problem/.test(e.message) && /Bad Id/.test(e.message) && /maybe/.test(e.message) && /deadine/.test(e.message) && /2026-13-01/.test(e.message),
  );
  assert.throws(() => update({}), /changes nothing/);
  assert.throws(() => parseUpdate(JSON.stringify({ hq_update: 1, source: "elsewhere", items: [{ id: "a", status: "idea" }] })), /source/);
});

test("isUpdate spots an update block in JSON or Markdown, and not a full export", () => {
  assert.equal(isUpdate('{"hq_update": 1, "source": "career"}'), true);
  const md = 'Done. Here is the HQ update:\n\n```json\n{ "hq_update": 1, "source": "career", "items": [ { "id": "app-a", "status": "submitted" } ] }\n```\n';
  assert.equal(isUpdate(md), true);
  assert.equal(parseUpdate(md).items[0].fields.status, "submitted");
  assert.equal(isUpdate('{"source": "career", "items": []}'), false);
});

test("an update changes only the fields given, applies over HQ edits and marks the item edited", async () => {
  const { raw, db, row } = seeded("career", [item("app-a", { organization: "Example Bank", next_action: "Write the cover letter" })]);
  raw.exec("UPDATE hq_items SET edited_at = '2026-12-02 00:00:00', title = 'My own title' WHERE ext_id = 'app-a'");
  const res = await applyUpdate(db, "owner", update({ items: [{ id: "app-a", status: "submitted", submitted: "2026-12-04" }] }));
  assert.deepEqual(res.changed, ['"My own title" (app-a)']);
  const r = row("app-a");
  assert.equal(r.status, "submitted");
  assert.equal(r.submitted, "2026-12-04");
  assert.equal(r.title, "My own title");
  assert.equal(r.next_action, "Write the cover letter");
  assert.ok(r.edited_at > "2026-12-02 00:00:00");
  assert.match(raw.prepare("SELECT summary FROM changes ORDER BY id DESC").get().summary, /1 changed/);
});

test("an update only adds links, never removes them", async () => {
  const { raw, db } = seeded("career", [item("app-a", { related_ids: ["app-b"] }), item("app-b"), item("app-c")]);
  await applyUpdate(db, "owner", update({ items: [{ id: "app-a", related_ids: ["app-c"] }] }));
  const links = raw.prepare("SELECT t.ext_id FROM hq_links l JOIN hq_items f ON f.id = l.from_item JOIN hq_items t ON t.id = l.to_item WHERE f.ext_id = 'app-a' ORDER BY 1").all();
  assert.deepEqual(links.map((l) => l.ext_id), ["app-b", "app-c"]);
});

test("an unknown reference blocks the whole update and nothing is written", async () => {
  const { raw, db, row } = seeded("career", [item("app-a")]);
  const u = update({
    items: [{ id: "app-a", status: "submitted" }, item("app-new")],
    touches: [{ contact: "contact-nobody", day: "2026-12-04", direction: "out" }],
  });
  const p = await previewUpdate(db, u);
  assert.equal(p.problems.length, 1);
  assert.match(p.problems[0], /contact-nobody/);
  await assert.rejects(applyUpdate(db, "owner", u), /contact-nobody/);
  assert.equal(row("app-a").status, "in_progress");
  assert.equal(row("app-new"), undefined);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM changes").get().n, 0);
});

test("references resolve in the update's own source first, then any source (Review Focus 1)", async () => {
  const masters = seeded("masters", [item("exam-shared", { type: "exam", title: "Masters copy" }), item("prog-only-masters", { type: "program" })]);
  seeded("career", [item("exam-shared", { type: "exam", title: "Career copy" }), item("contact-jane", { type: "contact", status: "idea" })], { db: masters });
  const { db } = masters;
  const u = update({ items: [{ id: "contact-jane", related_ids: ["exam-shared", "prog-only-masters"] }] });
  const p = await previewUpdate(db, u);
  assert.deepEqual(p.problems, []);
  await applyUpdate(db, "owner", u);
  const targets = await db
    .prepare("SELECT t.source, t.ext_id FROM hq_links l JOIN hq_items f ON f.id = l.from_item JOIN hq_items t ON t.id = l.to_item WHERE f.ext_id = 'contact-jane' ORDER BY t.ext_id")
    .all();
  assert.deepEqual(targets.results.map((t) => `${t.source}:${t.ext_id}`), ["career:exam-shared", "masters:prog-only-masters"]);
});

test("a new item needs a type, title and status; one that has them can be referenced in the same update", async () => {
  const { db } = seeded("career", [item("app-a")]);
  const missing = await previewUpdate(db, update({ items: [{ id: "contact-new", type: "contact", status: "idea" }] }));
  assert.equal(missing.problems.length, 1);
  assert.match(missing.problems[0], /contact-new.*title/);

  const u = update({
    items: [{ id: "contact-new", type: "contact", title: "Jane Example", organization: "Example Bank", status: "idea", related_ids: ["app-a"] }],
    touches: [
      { contact: "contact-new", day: "2026-12-11", direction: "out", summary: "Follow-up" },
      { contact: "contact-new", day: "2026-12-04", direction: "out", channel: "linkedin", summary: "First note" },
    ],
  });
  const p = await previewUpdate(db, u);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.added, ['"Jane Example" (contact-new)']);
  await applyUpdate(db, "owner", u);
  const c = await db.prepare("SELECT c.* FROM hq_contacts c JOIN hq_items i ON i.id = c.item_id WHERE i.ext_id = 'contact-new'").first();
  // Applied in day order: the first note, then the one follow-up.
  assert.equal(c.stage, "sent");
  assert.equal(c.follow_ups_sent, 1);
  assert.equal(c.follow_up, "2026-12-18");
});

test("letters, checklist cells, stages and firms go through the same rules as the HQ pages", async () => {
  const { db, raw } = seeded("masters", [
    item("contact-prof", { type: "contact", status: "idea" }),
    item("program-msc", { type: "program" }),
    item("doc-cv", { type: "document", status: "in_progress" }),
  ]);
  const u = parseUpdate(
    JSON.stringify({
      hq_update: 1,
      source: "masters",
      letters: [{ referee: "contact-prof", app: "program-msc", status: "agreed" }],
      requirements: [{ doc: "doc-cv", app: "program-msc", status: "ready" }],
      stages: [{ contact: "contact-prof", stage: "chat_booked" }],
      firms: [{ name: "Example Bank", app_limit: 3 }],
    }),
  );
  await applyUpdate(db, "owner", u);
  assert.equal(raw.prepare("SELECT status FROM hq_letters").get().status, "agreed");
  assert.equal(raw.prepare("SELECT is_referee, stage FROM hq_contacts").get().is_referee, 1);
  assert.equal(raw.prepare("SELECT stage FROM hq_contacts").get().stage, "chat_booked");
  const cell = raw.prepare("SELECT requirement, status FROM hq_requirements").get();
  assert.deepEqual({ ...cell }, { requirement: "required", status: "ready" });
  assert.equal(raw.prepare("SELECT app_limit FROM hq_firms WHERE name = 'example bank'").get().app_limit, 3);

  // A second update touches only what it names: the firm keeps its limit, the cell its status.
  await applyUpdate(db, "owner", parseUpdate(JSON.stringify({ hq_update: 1, source: "masters", firms: [{ name: "EXAMPLE BANK ", sponsorship: "yes" }], requirements: [{ doc: "doc-cv", app: "program-msc", note: "v3" }] })));
  const firm = raw.prepare("SELECT app_limit, sponsorship FROM hq_firms").get();
  assert.deepEqual({ ...firm }, { app_limit: 3, sponsorship: "yes" });
  assert.equal(raw.prepare("SELECT status FROM hq_requirements").get().status, "ready");

  // A wrong kind of item is a problem: a document is not a referee.
  const wrong = await previewUpdate(db, parseUpdate(JSON.stringify({ hq_update: 1, source: "masters", letters: [{ referee: "doc-cv", app: "program-msc" }] })));
  assert.match(wrong.problems.join(), /doc-cv.*not a contact/);
});

test("previewImport counts what a full export would add, update and keep; applyImport writes and logs it", async () => {
  const { raw, db } = seeded("career", [item("app-a"), item("app-b")]);
  raw.exec("UPDATE hq_items SET edited_at = '2026-12-02 00:00:00' WHERE ext_id = 'app-b'");
  const exp = parseExport(JSON.stringify({ source: "career", items: [item("app-a", { status: "submitted" }), item("app-b", { status: "submitted" }), item("app-c", { related_ids: ["app-a"] })] }));
  assert.deepEqual(await previewImport(db, exp, false), { added: 1, updated: 1, skipped: 1, links: 1 });
  assert.deepEqual(await previewImport(db, exp, true), { added: 1, updated: 2, skipped: 0, links: 1 });
  await applyImport(db, "owner", exp, false, "2026-12-04 01:00:00");
  const statuses = raw.prepare("SELECT ext_id, status FROM hq_items ORDER BY ext_id").all().map((r) => `${r.ext_id}:${r.status}`);
  assert.deepEqual(statuses, ["app-a:submitted", "app-b:in_progress", "app-c:in_progress"]);
  assert.match(raw.prepare("SELECT summary FROM changes ORDER BY id DESC").get().summary, /Imported the career export/);
});

test("the Claude instructions list every type, status and stage", () => {
  const text = claudeInstructions();
  for (const v of [...TYPES, ...STATUSES, ...STAGES]) assert.ok(text.includes(v), `missing ${v}`);
  assert.match(text, /hq_update/);
  assert.match(text, /connector/i);
  // One text serves both Projects: Claude picks the source rather than copying the example's.
  assert.match(text, /"masters" for master's/);
  assert.match(text, /use the source this Project is about/);
});

test("the instructions cover the whole life: the overview first, areas, and what never to save", () => {
  const text = claudeInstructions();
  assert.match(text, /my private headquarters/);
  assert.match(text, /hq_overview/);
  for (const id of ["career", "projects", "people", "health"]) assert.match(text, new RegExp(`"${id}"`));
  assert.match(text, /without asking/);
  assert.match(text, /in one line/);
  assert.match(text, /Never save a guess/);
  assert.match(text, /passwords, or card, account or ID numbers/);
  assert.match(text, /hq_list_documents before you write a CV/);
  assert.match(text, /hq_save_document/);
});
