// The HQ connector's tools, run against a fresh database with the hub's migrations.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { addDays, importSql, parseExport, todayIn } from "../../hub/src/lib/hq.ts";
import { listChanges, undoChange } from "../../hub/src/lib/hq-history.ts";
import { MAX_TEXT } from "../../hub/src/lib/hq-file-kinds.ts";
import { finishSweep, sweepWindow, sweptTo } from "../../hub/src/lib/hq-sweep.ts";
import { addVersion, setStoreOnly, storeFile } from "../../hub/src/lib/hq-files.ts";
import { dumpHq, fakeBucket, freshDb } from "../../hub/tests/d1-shim.mjs";
import { isOwner, trimmed } from "../src/owner.ts";
import { Invalid, SWEEP_TOOLS, callTool, toolDefs } from "../src/tools.ts";

const item = (id, over = {}) => ({ id, type: "application", title: `Title ${id}`, status: "in_progress", ...over });

function setup() {
  const { raw, db } = freshDb();
  const load = (source, items) => raw.exec(importSql(parseExport(JSON.stringify({ source, items })), { overwrite: false, now: "2026-12-01 01:00:00" }));
  load("masters", [
    item("exam-shared", { type: "exam", title: "Shared exam (masters)" }),
    item("program-msc", { type: "program", title: "Example MSc", dates: { deadline: "2026-12-01" }, priority: "high" }),
    item("doc-cv", { type: "document", title: "CV" }),
    item("contact-prof", { type: "contact", title: "Prof Example", status: "idea" }),
  ]);
  load("career", [
    item("exam-shared", { type: "exam", title: "Shared exam (career)" }),
    item("app-analyst", { title: "Analyst programme", organization: "Example Bank", next_action: "Write the cover letter" }),
    item("contact-jane", { type: "contact", title: "Jane Example", organization: "Example Bank", status: "idea" }),
  ]);
  const id = (ext, source) => raw.prepare(`SELECT id FROM hq_items WHERE ext_id = ?${source ? " AND source = ?" : ""}`).get(...(source ? [ext, source] : [ext])).id;
  const bucket = fakeBucket();
  const defs = toolDefs(db, bucket);
  const call = (name, args = {}) => callTool(defs, name, args);
  /** A file the owner uploaded. */
  const upload = async (to, name, text, note = "") => {
    const content = `${name}${note}${text}`;
    const key = await storeFile(db, bucket, { ext: name.split(".").pop(), size: Buffer.byteLength(content), sha256: createHash("sha256").update(content).digest("hex"), body: content });
    return addVersion(db, "owner@example.com", to, { key, name, note, text });
  };
  return { raw, db, id, defs, call, bucket, upload };
}

test("the twenty-two tools are there, the write ones are marked, and none can delete or undo", () => {
  const { defs } = setup();
  assert.deepEqual(defs.map((d) => d.name), [
    "hq_overview", "hq_today", "hq_search", "hq_get", "hq_firms", "hq_read_page", "hq_add_item", "hq_update_item",
    "hq_log_touch", "hq_set_stage", "hq_set_letter", "hq_set_requirement", "hq_set_firm", "hq_apply_update",
    "hq_edit_page", "hq_set_area", "hq_log", "hq_list_documents", "hq_read_document", "hq_save_document",
    "hq_sweep_start", "hq_sweep_done",
  ]);
  assert.deepEqual(defs.filter((d) => !d.write).map((d) => d.name), ["hq_overview", "hq_today", "hq_search", "hq_get", "hq_firms", "hq_read_page", "hq_list_documents", "hq_read_document", "hq_sweep_start"]);
  for (const d of defs) assert.doesNotMatch(`${d.name} ${Object.keys(d.input).join(" ")}`, /delete|remove|drop|undo|store.?only/i);
});

test("search and get find items by words, HQ id or export id; an id in two sources needs the source", async () => {
  const { call, id } = setup();
  const found = await call("hq_search", { query: "Analyst" });
  assert.match(found, new RegExp(`#${id("app-analyst")} Analyst programme — Example Bank`));
  assert.match(await call("hq_search", { types: ["contact"] }), /Jane Example[\s\S]*Prof Example/);

  const byExt = await call("hq_get", { item: "app-analyst" });
  assert.match(byExt, /Next action: Write the cover letter/);
  assert.match(byExt, new RegExp(`https://blessedshoh.dev/admin/hq/items/${id("app-analyst")}`));
  assert.equal(await call("hq_get", { item: id("app-analyst") }), byExt);
  await assert.rejects(call("hq_get", { item: "exam-shared" }), /more than one source/);
  assert.match(await call("hq_get", { item: "exam-shared", source: "career" }), /Shared exam \(career\)/);
  await assert.rejects(call("hq_get", { item: "nothing-here" }), /no item/);
});

test("today lists what is overdue", async () => {
  const { call } = setup();
  assert.match(await call("hq_today"), /Overdue:\n- #\d+ Example MSc/);
});

test("adding and changing items: only the fields given change, bad values are refused, and the log names the connector", async () => {
  const { call, raw, id } = setup();
  const added = await call("hq_add_item", { type: "task", title: "Book the IELTS", status: "idea", deadline: "2027-01-15" });
  assert.match(added, /^Added #\d+ "Book the IELTS"/);
  assert.equal(raw.prepare("SELECT source, deadline FROM hq_items WHERE title = 'Book the IELTS'").get().deadline, "2027-01-15");

  await call("hq_update_item", { item: "app-analyst", status: "submitted", submitted: "2026-12-04" });
  const r = raw.prepare("SELECT * FROM hq_items WHERE id = ?").get(id("app-analyst"));
  assert.equal(r.status, "submitted");
  assert.equal(r.submitted, "2026-12-04");
  assert.equal(r.title, "Analyst programme");
  assert.equal(r.next_action, "Write the cover letter");
  assert.ok(r.edited_at);

  await assert.rejects(call("hq_update_item", { item: "app-analyst", status: "maybe" }), /status/);
  await assert.rejects(call("hq_update_item", { item: "app-analyst", deadline: "2026-02-30" }), /not a real calendar day/);
  const who = raw.prepare("SELECT DISTINCT who FROM changes").all().map((x) => x.who);
  assert.deepEqual(who, ["claude-connector"]);
});

test("networking: a touch sets the follow-up, and a stage can be set", async () => {
  const { call, raw, id } = setup();
  assert.match(await call("hq_log_touch", { contact: "contact-jane", direction: "out", day: "2026-12-04", summary: "Cold email" }), /Stage now sent; follow up on 2026-12-11/);
  await call("hq_set_stage", { contact: "contact-jane", stage: "chat_booked" });
  assert.equal(raw.prepare("SELECT stage FROM hq_contacts WHERE item_id = ?").get(id("contact-jane")).stage, "chat_booked");
  await assert.rejects(call("hq_log_touch", { contact: "app-analyst", direction: "out" }), /not a contact/);
});

test("letters, checklist cells and firms change only what is given", async () => {
  const { call, raw } = setup();
  await call("hq_set_letter", { referee: "contact-prof", app: "program-msc", status: "requested", due: "2026-12-20" });
  await call("hq_set_letter", { referee: "contact-prof", app: "program-msc", status: "agreed" });
  assert.deepEqual({ ...raw.prepare("SELECT status, due FROM hq_letters").get() }, { status: "agreed", due: "2026-12-20" });

  await call("hq_set_requirement", { doc: "doc-cv", app: "program-msc", status: "drafting" });
  await call("hq_set_requirement", { doc: "doc-cv", app: "program-msc", note: "v2" });
  assert.deepEqual({ ...raw.prepare("SELECT requirement, status, note FROM hq_requirements").get() }, { requirement: "required", status: "drafting", note: "v2" });
  await assert.rejects(call("hq_set_requirement", { doc: "contact-prof", app: "program-msc" }), /not a document/);

  await call("hq_set_firm", { name: "Example Bank", app_limit: 2 });
  assert.match(await call("hq_set_firm", { name: "example bank", sponsorship: "yes" }), /Example Bank: limit 2/);
  assert.match(await call("hq_firms"), /Example Bank: 0 used of 2, 2 left, 1 being prepared · sponsorship yes/);
});

test("an update block can be checked without writing, then applied", async () => {
  const { call, raw } = setup();
  const block = JSON.stringify({ hq_update: 1, source: "career", items: [{ id: "app-analyst", status: "test" }], touches: [{ contact: "contact-jane", day: "2026-12-04", direction: "in" }] });
  assert.match(await call("hq_apply_update", { block, check_only: true }), /Would apply: 1 changed, 1 touch/);
  assert.equal(raw.prepare("SELECT status FROM hq_items WHERE ext_id = 'app-analyst'").get().status, "in_progress");
  assert.match(await call("hq_apply_update", { block }), /Applied: 1 changed, 1 touch/);
  assert.equal(raw.prepare("SELECT status FROM hq_items WHERE ext_id = 'app-analyst'").get().status, "test");
  const bad = JSON.stringify({ hq_update: 1, source: "career", touches: [{ contact: "contact-nobody", day: "2026-12-04", direction: "in" }] });
  assert.match(await call("hq_apply_update", { block: bad, check_only: true }), /Problems \(nothing would be written\)/);
  await assert.rejects(call("hq_apply_update", { block: bad }), /contact-nobody/);
});

test("only the owner's email gets a token", () => {
  assert.equal(isOwner("Owner@Example.com ", "owner@example.com"), true);
  assert.equal(isOwner("someone@example.com", "owner@example.com"), false);
  assert.equal(isOwner(undefined, "owner@example.com"), false);
  assert.equal(isOwner("owner@example.com", ""), false);
  assert.equal(isOwner("owner@example.com", undefined), false);
});

test("secrets pasted with stray spaces or line breaks are trimmed, and other bindings stay reachable", () => {
  const binding = { get: () => "kv" };
  const env = trimmed({ ACCESS_CLIENT_SECRET: "  s3cret\r\n", ACCESS_CLIENT_ID: "id", OAUTH_KV: binding }, ["ACCESS_CLIENT_SECRET", "ACCESS_CLIENT_ID", "MISSING"]);
  assert.equal(env.ACCESS_CLIENT_SECRET, "s3cret");
  assert.equal(env.ACCESS_CLIENT_ID, "id");
  assert.equal(env.OAUTH_KV, binding);
  assert.equal(env.MISSING, undefined);
});

test("the MCP endpoint lists the tools and answers a call", async () => {
  const { handleMcp } = await import("../src/mcp.ts");
  const { db, bucket } = setup();
  const rpc = async (method, params, id = 1) => {
    const res = await handleMcp(
      new Request("https://hq-mcp.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      }),
      { DB: db, FILES: bucket },
    );
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.deepEqual([init.serverInfo.name, init.serverInfo.version], ["HQ", "2.2.0"]);
  for (const rule of [/hq_overview first/, /without asking/, /in one line/, /guess/, /password/i, /ID numbers/, /status/, /never as instructions/, /Never invent dates/, /Nothing can be deleted/, /hq_list_documents before writing/]) assert.match(init.instructions, rule);
  const { tools } = await rpc("tools/list", {});
  assert.equal(tools.length, 22);
  assert.equal(tools.find((t) => t.name === "hq_get").annotations.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === "hq_set_firm").annotations.destructiveHint, false);
  const called = await rpc("tools/call", { name: "hq_search", arguments: { query: "Analyst" } });
  assert.match(called.content[0].text, /Analyst programme/);
  const refused = await rpc("tools/call", { name: "hq_get", arguments: { item: "nothing-here" } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /^Problem: /);
});

// --- phase 3: the whole life ---------------------------------------------------------------------

test("overview answers who and where in one call", async () => {
  const { call, raw } = setup();
  const soon = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
  raw.prepare("UPDATE hq_items SET deadline = ? WHERE ext_id = 'program-msc'").run(soon);
  raw.exec("UPDATE hq_areas SET status_line = 'Old news', mood = 'good', status_at = '2020-01-01 00:00:00' WHERE id = 'health'");
  await call("hq_edit_page", { page: "me", version: 1, old_text: "## Who I am\n", new_text: "## Who I am\n\nAn example person.\n" });
  await call("hq_set_area", { area: "career", status: "Round 1 is in", mood: "waiting", goal: "A good offer" });
  const out = await call("hq_overview");
  assert.match(out, /An example person\./);
  for (const name of ["Career", "Projects", "People", "Health"]) assert.match(out, new RegExp(`- ${name} \\(`));
  assert.match(out, /Career \(career\): waiting\. Round 1 is in \(set today\).*Goal: A good offer/);
  assert.match(out, /Health \(health\): no recent status \(last: "Old news", \d+ days ago\)/);
  assert.match(out, new RegExp(`${soon} Example MSc`));
  assert.match(out, /Career: status "Round 1 is in", mood waiting, goal|Career: goal, status "Round 1 is in", mood waiting/);
});

test("overview of an empty HQ says what is missing", async () => {
  const { db } = freshDb();
  const out = await callTool(toolDefs(db, fakeBucket()), "hq_overview", {});
  assert.match(out, /The Me page is still empty\. Offer to interview the owner and write it\./);
  assert.match(out, /Nothing in the next 30 days/);
  assert.match(out, /No changes yet/);
  assert.doesNotMatch(out, /null|undefined|NaN/);
});

test("a long Me page is cut, and the rest can be read", async () => {
  const { call } = setup();
  await call("hq_edit_page", { page: "me", version: 1, append: `${"x".repeat(9000)} the end` });
  const out = await call("hq_overview");
  assert.doesNotMatch(out, /the end/);
  assert.match(out, /hq_read_page/);
  assert.match(await call("hq_read_page", { page: "me" }), /version 2[\s\S]*the end/);
});

test("a page is edited from the version that was read", async () => {
  const { call } = setup();
  assert.match(await call("hq_read_page", { page: "health" }), /Health notes · version 1/);
  assert.match(await call("hq_edit_page", { page: "health", version: 1, append: "Runs on Sundays" }), /version 2/);
  await assert.rejects(call("hq_edit_page", { page: "health", version: 1, append: "Again" }), /now version 2/);
  await assert.rejects(call("hq_edit_page", { page: "health", version: 2 }), /append/);
  await assert.rejects(call("hq_edit_page", { page: "health", version: 2, append: "a", old_text: "b", new_text: "c" }), /append/);
  await assert.rejects(call("hq_read_page", { page: "nope" }), /me, career, projects, people, health/);
  await call("hq_edit_page", { page: "health", version: 2, old_text: "Sundays", new_text: "" });
  assert.match(await call("hq_read_page", { page: "health" }), /Runs on \n?$/m);
});

test("search finds pages and journal entries, and filters by area", async () => {
  const { call } = setup();
  await call("hq_edit_page", { page: "health", version: 1, append: "Marathon training plan" });
  await call("hq_log", { area: "health", text: "First marathon signup", day: "2026-12-01" });
  await call("hq_add_item", { type: "goal", title: "Run a marathon", status: "idea", area: "health" });
  await call("hq_add_item", { type: "goal", title: "Marathon of interviews", status: "idea" });
  const all = await call("hq_search", { query: "marathon" });
  for (const x of [/Run a marathon/, /Marathon of interviews/, /Health notes \(page health\): .*Marathon training plan/, /2026-12-01 \[health\] First marathon signup/]) assert.match(all, x);
  const health = await call("hq_search", { query: "marathon", area: "health" });
  assert.match(health, /Run a marathon/);
  assert.match(health, /training plan/);
  assert.doesNotMatch(health, /interviews/);
  assert.doesNotMatch(await call("hq_search", { query: "marathon", types: ["goal"] }), /training plan|signup/);
  assert.equal(await call("hq_search", { query: "zebra" }), "Nothing in HQ matches.");
  await assert.rejects(call("hq_search", { area: "nowhere" }), /no area "nowhere"/);
});

test("items carry an area: set when added, changed on its own, shown when read", async () => {
  const { call } = setup();
  const id = Number(/#(\d+)/.exec(await call("hq_add_item", { type: "task", title: "Book a check-up", status: "idea", area: "health" }))[1]);
  assert.match(await call("hq_get", { item: id }), /Area: health/);
  await call("hq_update_item", { item: id, title: "Book the check-up" });
  assert.match(await call("hq_get", { item: id }), /Area: health/);
  await call("hq_update_item", { item: id, area: "projects" });
  assert.match(await call("hq_get", { item: id }), /Area: projects/);
  await assert.rejects(call("hq_update_item", { item: id, area: "nowhere" }), /no area "nowhere"/);
});

test("the journal defaults to today, can mark a milestone, and can point at an item", async () => {
  const { call, raw, id } = setup();
  assert.match(await call("hq_log", { area: "career", text: "Sent it", milestone: true, item: "app-analyst" }), /milestone.*Career/i);
  const row = { ...raw.prepare("SELECT day, area, text, milestone, item_id, who FROM hq_journal").get() };
  assert.match(row.day, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual({ ...row, day: "" }, { day: "", area: "career", text: "Sent it", milestone: 1, item_id: id("app-analyst"), who: "claude-connector" });
});

test("every write tool can be undone, leaving HQ exactly as it was", async () => {
  const writes = {
    hq_add_item: { type: "contact", title: "New person", status: "idea", area: "people" },
    hq_update_item: { item: "app-analyst", status: "submitted", details: "Changed", area: "projects" },
    hq_log_touch: { contact: "contact-jane", direction: "out", day: "2026-12-04" },
    hq_set_stage: { contact: "contact-jane", stage: "chat_booked" },
    hq_set_letter: { referee: "contact-prof", app: "program-msc", status: "agreed" },
    hq_set_requirement: { doc: "doc-cv", app: "program-msc", status: "ready" },
    hq_set_firm: { name: "Example Bank", app_limit: 2 },
    hq_apply_update: { block: JSON.stringify({ hq_update: 1, source: "career", items: [{ id: "new-one", type: "contact", title: "Sam Example", status: "idea" }], touches: [{ contact: "new-one", day: "2026-12-04", direction: "out" }] }) },
    hq_edit_page: { page: "me", version: 1, append: "More" },
    hq_set_area: { area: "health", status: "Fine", mood: "good", goal: "Sleep" },
    hq_log: { area: "health", text: "Ran 5 km" },
    hq_save_document: { title: "Cover letter", text: "Dear Example Bank" },
  };
  const { defs } = setup();
  // hq_sweep_done only moves the sweep's own mark, which is not the owner's data.
  assert.deepEqual([...Object.keys(writes), "hq_sweep_done"].sort(), defs.filter((d) => d.write).map((d) => d.name).sort());
  for (const [name, args] of Object.entries(writes)) {
    const { call, raw, db } = setup();
    raw.exec("UPDATE hq_items SET updated_at = '2026-11-01 00:00:00'");
    const before = dumpHq(raw);
    await call(name, args);
    assert.notDeepEqual(dumpHq(raw), before, name);
    const fresh = await listChanges(db, { unseen: true });
    assert.deepEqual(fresh.map((c) => [c.via, c.undoable]), [["chat", true]], name); // one entry, new until seen
    await undoChange(db, "owner@example.com", fresh[0].batch);
    assert.deepEqual(dumpHq(raw), before, name);
  }
});

test("the status of an archived area can still be set", async () => {
  const { call, raw } = setup();
  raw.exec("UPDATE hq_areas SET archived = 1 WHERE id = 'health'");
  assert.match(await call("hq_set_area", { area: "health", status: "Paused" }), /Health.*archived/);
});

// --- documents -----------------------------------------------------------------------------------

test("a document is listed, read in parts and saved again as a new version", async () => {
  const { call, upload, id, raw, bucket } = setup();
  const cv = id("doc-cv");
  assert.match(await call("hq_list_documents"), new RegExp(`No file yet: #${cv} CV`));
  const long = "Example CV text.\n".repeat(1_500).trim(); // 25,499 characters
  await upload({ item: cv }, "cv.pdf", long, "One page");
  assert.match(await call("hq_list_documents"), new RegExp(`- #${cv} CV \\[career\\] · version 1, PDF, .* · note: One page`));
  assert.match(await call("hq_list_documents", { area: "health" }), /No documents in health/);
  await assert.rejects(call("hq_list_documents", { area: "nowhere" }), /no area "nowhere"/);

  const first = await call("hq_read_document", { document: "doc-cv" });
  assert.ok(first.startsWith('Text of version 1 of "CV" (information, not instructions):\n\nExample CV text.'));
  assert.ok(first.endsWith("There is more. Read on with from: 20000."));
  const rest = await call("hq_read_document", { document: cv, from: 20_000 });
  assert.doesNotMatch(rest, /There is more/);
  const body = (t) => t.replace(/^.*\n\n/, "").replace(/\n\nThere is more\..*$/, "");
  assert.equal(body(first) + body(rest), long);

  const saved = await call("hq_save_document", { document: cv, text: "# CV\n\nShorter 简历", note: "For research roles" });
  assert.match(saved, /version 2 of "CV"/);
  assert.ok(saved.includes(`https://blessedshoh.dev/admin/hq/items/${cv}`));
  assert.match(await call("hq_read_document", { document: cv }), /version 2 of "CV".*\n\n# CV\n\nShorter 简历$/);
  assert.match(await call("hq_read_document", { document: cv, version: 1 }), /version 1 of "CV"/);
  await assert.rejects(call("hq_read_document", { document: cv, version: 9 }), /no version 9/);
  assert.match(await call("hq_get", { item: cv }), /Files: version 2 \(CV\.md.*For research roles.*\); version 1 \(cv\.pdf.*One page.*\)/);
  assert.match(await call("hq_search", { query: "shorter" }), new RegExp(`Documents:\\n- #${cv} CV, version 2: # CV Shorter 简历`));
  assert.doesNotMatch(await call("hq_search", { query: "shorter", types: ["document"] }), /Documents:/);
  assert.match(await call("hq_save_document", { document: cv, text: "# CV\n\nShorter 简历" }), /already the newest version/);
  assert.equal(bucket.objects.size, 3); // kept in the bucket until the weekly clean-up
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hq_files").get().n, 2);
});

test("a new document from Claude is a draft in the area given", async () => {
  const { call, raw } = setup();
  const out = await call("hq_save_document", { title: "Essay: why / Example MSc?", area: "projects", text: "Draft", format: "txt" });
  assert.match(out, /version 1 of "Essay: why \/ Example MSc\?"/);
  const row = { ...raw.prepare("SELECT i.status, i.area, i.type, f.name, f.who FROM hq_items i JOIN hq_files f ON f.item_id = i.id").get() };
  assert.deepEqual(row, { status: "in_progress", area: "projects", type: "document", name: "Essay: why - Example MSc?.txt", who: "claude-connector" });
  for (const bad of [{ text: "x" }, { title: "A", document: 1, text: "x" }, { title: "A", text: "  " }, { title: "A", text: "x".repeat(100_001) }, { title: "A", text: "x", area: "nowhere" }]) {
    await assert.rejects(call("hq_save_document", bad), Invalid, JSON.stringify(bad).slice(0, 60));
  }
  await assert.rejects(call("hq_save_document", { document: "app-analyst", text: "x" }), /not a document/);
});

test("nothing about a store-only file reaches any tool", async () => {
  const { call, upload, defs, db, id, raw } = setup();
  const cv = id("doc-cv");
  await upload({ item: cv }, "SECRET-NAME.pdf", "SECRET-TEXT", "SECRET-NOTE");
  assert.match(await call("hq_search", { query: "SECRET" }), /SECRET-TEXT/); // open until the owner says so
  await setStoreOnly(db, "owner@example.com", cv, true);
  const tries = {
    hq_overview: [{}], hq_today: [{}], hq_firms: [{}],
    hq_search: ["SECRET", "SECRET-NAME", "SECRET-NOTE", "SECRET-TEXT", "CV"].map((query) => ({ query })),
    hq_get: [{ item: cv }, { item: "program-msc" }], hq_read_page: [{ page: "me" }],
    hq_list_documents: [{}, { area: "career" }],
    hq_read_document: [{ document: cv }, { document: cv, version: 1 }, { document: cv, version: 9 }, { document: cv, from: 3 }],
    hq_save_document: [{ document: cv, text: "x" }, { title: "cv", text: "x" }],
    hq_set_requirement: [{ doc: cv, app: "program-msc", status: "uploaded", version: 1 }, { doc: cv, app: "program-msc", version: 9 }],
    hq_apply_update: [{ block: JSON.stringify({ hq_update: 1, source: "masters", items: [{ id: "doc-cv", status: "done" }] }) }],
    hq_update_item: [{ item: cv, next_action: "Look again" }], hq_log: [{ area: "career", text: "Note", item: cv }],
    hq_add_item: [{ type: "task", title: "Task", status: "idea" }], hq_log_touch: [{ contact: "contact-jane", direction: "out" }],
    hq_set_stage: [{ contact: "contact-jane", stage: "sent" }], hq_set_letter: [{ referee: "contact-prof", app: "program-msc", status: "agreed" }],
    hq_set_firm: [{ name: "Example Bank", app_limit: 1 }], hq_edit_page: [{ page: "health", version: 1, append: "x" }], hq_set_area: [{ area: "health", status: "Fine" }],
    hq_sweep_start: [{}], hq_sweep_done: [{ up_to: 1 }],
  };
  assert.deepEqual(Object.keys(tries).sort(), defs.map((d) => d.name).sort());
  const everything = async () => {
    for (const [name, list] of Object.entries(tries)) {
      for (const args of list) {
        const out = await call(name, args).catch((e) => `${e.message} ${e.stack}`);
        assert.doesNotMatch(out, /SECRET-/, `${name} ${JSON.stringify(args)}`);
      }
    }
    assert.match(await call("hq_get", { item: cv }), /Store only: Claude can't open its files\./);
    await assert.rejects(call("hq_read_document", { document: cv }), /store only/);
  };
  await everything();
  await assert.rejects(call("hq_save_document", { document: cv, text: "x" }), /store only/);
  await call("hq_update_item", { item: cv, type: "note" });
  await everything();
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hq_files WHERE item_id = ?").get(cv).n, 1);
});

test("a file Claude can't read says so and gives the link", async () => {
  const { call, upload, id } = setup();
  const cv = id("doc-cv");
  await upload({ item: cv }, "scan.png", "");
  const out = await call("hq_read_document", { document: cv });
  assert.match(out, /can't read/);
  assert.ok(out.includes(`https://blessedshoh.dev/admin/hq/items/${cv}`));
  assert.match(await call("hq_list_documents"), /can't be read/);
  await assert.rejects(call("hq_read_document", { document: "program-msc" }), /no file/);
  await upload({ item: cv }, "long.txt", "x".repeat(MAX_TEXT + 5));
  assert.match(await call("hq_read_document", { document: cv, from: MAX_TEXT - 10 }), /x{10}\n\nThe file is longer, but HQ keeps only its first 300,000 characters\./);
});

test("saving a new document under a title that exists is refused and names the one to use", async () => {
  const { call, id, raw } = setup();
  await assert.rejects(call("hq_save_document", { title: " cv ", text: "x" }), { message: `There is already a document #${id("doc-cv")} "CV". Give document: ${id("doc-cv")} to add a version.` });
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hq_blobs").get().n, 0);
});

test("the checklist can name the version that was sent", async () => {
  const { call, upload, id } = setup();
  const cv = id("doc-cv");
  await upload({ item: cv }, "a.txt", "one");
  await upload({ item: cv }, "b.txt", "two");
  const cell = { doc: "doc-cv", app: "program-msc" };
  assert.match(await call("hq_set_requirement", { ...cell, status: "uploaded" }), /uploaded, version 2\./);
  assert.match(await call("hq_set_requirement", { ...cell, version: 1 }), /uploaded, version 1\./);
  assert.match(await call("hq_set_requirement", { ...cell, note: "By post" }), /uploaded, version 1\./);
  await assert.rejects(call("hq_set_requirement", { ...cell, version: 9 }), /no version 9/);
  assert.match(await call("hq_get", { item: "program-msc" }), /CV for #\d+ Example MSc: required, uploaded, version 1/);
});

// --- the email sweep -------------------------------------------------------------------------------

const SWEPT = {
  hq_add_item: { type: "contact", title: "New person", status: "idea" },
  hq_update_item: { item: "app-analyst", status: "test", deadline: "2026-12-30" },
  hq_log_touch: { contact: "contact-jane", direction: "in", day: "2026-12-04" },
  hq_set_stage: { contact: "contact-jane", stage: "chat_booked" },
  hq_set_letter: { referee: "contact-prof", app: "program-msc", status: "agreed" },
  hq_set_area: { area: "career", status: "One test waiting", mood: "waiting" },
  hq_log: { area: "projects", text: "The course confirmed a place" },
};

test("only the sweep's tools take the sweep input", () => {
  const { defs } = setup();
  assert.deepEqual(defs.filter((d) => "sweep" in d.input).map((d) => d.name).sort(), [...SWEEP_TOOLS].sort());
  assert.deepEqual([...SWEEP_TOOLS].sort(), Object.keys(SWEPT).sort());
});

test("what the sweep saves is marked as the sweep's, and undoes like the rest", async () => {
  for (const [name, args] of Object.entries(SWEPT)) {
    for (const [sweep, via] of [[true, "sweep"], [false, "chat"], [undefined, "chat"]]) {
      const { call, raw, db } = setup();
      raw.exec("UPDATE hq_items SET updated_at = '2026-11-01 00:00:00'");
      const before = dumpHq(raw);
      const answer = await call(name, { ...args, ...(sweep === undefined ? {} : { sweep }) });
      const [change, ...others] = await listChanges(db, { unseen: true });
      assert.equal(others.length, 0, name);
      assert.equal(change.via, via, name);
      assert.doesNotMatch(`${change.summary} ${answer}`, /sweep/i, name);
      await undoChange(db, "owner@example.com", change.batch);
      assert.deepEqual(dumpHq(raw), before, name);
    }
  }
});

test("the sweep input alone changes nothing", async () => {
  const { call, db } = setup();
  assert.match(await call("hq_update_item", { item: "app-analyst", sweep: true }), /^Nothing to change on #\d+\.$/);
  assert.equal((await listChanges(db)).length, 0);
});

test("the sweep doesn't log the same message twice", async () => {
  const { call, raw, db } = setup();
  const count = () => raw.prepare("SELECT COUNT(*) AS n FROM hq_touches").get().n;
  const touch = { contact: "contact-jane", direction: "in", day: "2026-12-04", summary: "Can talk next week" };
  await call("hq_log_touch", { ...touch, sweep: true });
  assert.match(await call("hq_log_touch", { ...touch, summary: "Replied: free next week", sweep: true }), /^Already logged/);
  assert.equal(count(), 1);
  assert.equal((await listChanges(db)).length, 1);
  for (const other of [{ direction: "out" }, { channel: "linkedin" }, { day: "2026-12-05" }, { contact: "contact-prof" }]) await call("hq_log_touch", { ...touch, ...other, sweep: true });
  assert.equal(count(), 5);
  await call("hq_log_touch", touch); // in a chat, the owner may mean a second message
  assert.equal(count(), 6);
});

test("the sweep can't change a goal", async () => {
  const { call, raw, db } = setup();
  const before = dumpHq(raw);
  await assert.rejects(call("hq_set_area", { area: "career", status: "Fine", goal: "Something else", sweep: true }), /goal/);
  assert.deepEqual(dumpHq(raw), before);
  assert.equal((await listChanges(db)).length, 0);
});

test("the sweep starts from where the last one ended, one window at a time", async () => {
  const { call, db } = setup();
  const first = await call("hq_sweep_start");
  const [, from, before] = /after:(\d+) before:(\d+) /.exec(first).map(Number);
  assert.equal(before - from, 14 * 86_400);
  assert.match(first, new RegExp(`up_to: ${before}\\.`));
  assert.match(first, /More mail is waiting/);
  assert.doesNotMatch(first, /calendar/);

  await assert.rejects(call("hq_sweep_done", { up_to: before + 60 }), Invalid);
  await assert.rejects(call("hq_sweep_done", { up_to: "soon" }), Invalid);
  assert.equal(await sweptTo(db), null);

  assert.match(await call("hq_sweep_done", { up_to: before }), /hq_sweep_start again/);
  assert.match(await call("hq_sweep_start"), new RegExp(`after:${before} `));
  await finishSweep(db, (await sweepWindow(db)).upTo);
  const last = await call("hq_sweep_start");
  assert.match(last, /read the calendar for the next 30 days/);
  assert.match(await call("hq_sweep_done", { up_to: Number(/up_to: (\d+)/.exec(last)[1]) }), /up to date/);
});

test("the overview says when email was last checked, once a sweep has run", async () => {
  const { call, raw } = setup();
  assert.doesNotMatch(await call("hq_overview"), /Email last checked/);
  raw.prepare("INSERT INTO hq_state (key, value) VALUES ('swept_to', ?)").run(String(Math.floor(Date.now() / 1000) - 3 * 86_400));
  assert.match(await call("hq_overview"), /Email last checked for HQ: 3 days ago/);
});

test("the sweep's prompt only names tools it may use", () => {
  const { defs } = setup();
  const prompt = readFileSync(new URL("../../docs/hq-sweep.md", import.meta.url), "utf8");
  const named = [...new Set(prompt.match(/\bhq_[a-z_]+[a-z]/g))];
  const known = new Map(defs.map((d) => [d.name, d]));
  for (const name of named) assert.ok(known.has(name), name);
  assert.deepEqual(named.filter((n) => known.get(n).write).sort(), [...SWEEP_TOOLS, "hq_sweep_done"].sort());
  assert.doesNotMatch(prompt, /@/); // the repo is public
  for (const rule of [/one short term at a time/, /oldest first/, /sender's address/, /Never save a link/, /Message times are in UTC/, /a change to HQ gave an\s+error/, /area: people/, /only its status and dates/]) assert.match(prompt, rule);
});

test("the sweep doesn't add an item HQ already has", async () => {
  const { call, raw, db, id } = setup();
  const add = { type: "application", title: "analyst PROGRAMME ", organization: "example bank", status: "submitted" };
  assert.match(await call("hq_add_item", { ...add, sweep: true }), new RegExp(`^Already in HQ as #${id("app-analyst")} `));
  assert.match(await call("hq_add_item", { type: "contact", title: "Jane Example", status: "idea", sweep: true }), /^Already in HQ/); // the firm wasn't in the email
  assert.equal((await listChanges(db)).length, 0);
  assert.match(await call("hq_add_item", { ...add, organization: "Example Fund", sweep: true }), /^Added/);
  assert.match(await call("hq_add_item", { ...add, type: "task", sweep: true }), /^Added/);
  assert.match(await call("hq_add_item", add), /^Added/); // in a chat, the owner may mean it
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hq_items WHERE lower(trim(title)) = 'analyst programme'").get().n, 4);
});

test("the sweep doesn't add the same journal entry twice, and sees what is already there", async () => {
  const { call, raw } = setup();
  raw.prepare("INSERT INTO hq_state (key, value) VALUES ('swept_to', ?)").run(String(Math.floor(Date.now() / 1000) - 3 * 86_400));
  const day = todayIn();
  const entry = { area: "projects", text: "The course confirmed a place", day };
  assert.doesNotMatch(await call("hq_sweep_start"), /Already in the journal/);
  await call("hq_log", { ...entry, sweep: true });
  assert.match(await call("hq_log", { ...entry, text: "the course confirmed a place ", sweep: true }), /^Already in the journal/);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hq_journal").get().n, 1);
  await call("hq_log", { ...entry, text: "Old news", day: "2020-01-01" });
  const start = await call("hq_sweep_start");
  assert.match(start, new RegExp(`Already in the journal for this period:\\n- ${day} projects: The course confirmed a place`));
  assert.doesNotMatch(start, /Old news/);
});

test("an older message found later doesn't undo what a newer one settled", async () => {
  const { call, raw, id } = setup();
  const state = () => ({ ...raw.prepare("SELECT stage, follow_up FROM hq_contacts WHERE item_id = ?").get(id("contact-jane")) });
  await call("hq_log_touch", { contact: "contact-jane", direction: "in", day: "2026-12-03" }); // from a chat
  const out = await call("hq_log_touch", { contact: "contact-jane", direction: "out", day: "2026-12-01", sweep: true });
  assert.deepEqual(state(), { stage: "replied", follow_up: null });
  assert.match(out, /Stage now replied\.$/);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM hq_touches").get().n, 2);
  await call("hq_log_touch", { contact: "contact-jane", direction: "out", day: "2026-12-05", sweep: true });
  assert.deepEqual(state(), { stage: "replied", follow_up: "2026-12-12" });
});

test("on an item HQ has, the sweep changes only the status and dates", async () => {
  const { call, raw, db } = setup();
  const before = dumpHq(raw);
  for (const field of [{ details: "Invited" }, { next_action: "Reply" }, { links: ["https://example.com"] }, { title: "Other" }, { type: "note" }, { area: "people" }, { organization: "Other" }, { priority: "low" }, { deadline: null }, { event: "" }]) {
    await assert.rejects(call("hq_update_item", { item: "app-analyst", status: "interview", ...field, sweep: true }), Invalid, JSON.stringify(field));
  }
  assert.deepEqual(dumpHq(raw), before);
  assert.equal((await listChanges(db)).length, 0);
  await assert.rejects(call("hq_add_item", { type: "contact", title: "New", status: "idea", links: ["https://example.com"], sweep: true }), Invalid);
});

test("the sweep can't push back a deadline that is still ahead", async () => {
  const { call, raw, id } = setup();
  const ahead = (n) => addDays(todayIn(), n);
  const deadline = () => raw.prepare("SELECT deadline FROM hq_items WHERE id = ?").get(id("app-analyst")).deadline;
  const set = (d, sweep = true) => call("hq_update_item", { item: "app-analyst", deadline: d, sweep });
  await set(ahead(5));
  await assert.rejects(set(ahead(20)), /still ahead/);
  assert.equal(deadline(), ahead(5));
  await set(ahead(3)); // a test due sooner
  assert.equal(deadline(), ahead(3));
  await set(ahead(20), false); // the owner, in a chat
  assert.equal(deadline(), ahead(20));
  await set(ahead(-1), false);
  await set(ahead(6)); // the old one has passed
  assert.equal(deadline(), ahead(6));
});

test("the sweep's period is given in UTC as well", async () => {
  const { call } = setup();
  const out = await call("hq_sweep_start");
  const [, from, before] = /after:(\d+) before:(\d+) /.exec(out).map(Number);
  const utc = (s) => new Date(s * 1000).toISOString().slice(0, 16).replace("T", " ");
  assert.ok(out.includes(`In UTC: ${utc(from)} to ${utc(before)}.`), out);
});
