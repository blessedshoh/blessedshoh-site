// The HQ connector's tools, run against a fresh database with the hub's migrations.
import assert from "node:assert/strict";
import { test } from "node:test";

import { importSql, parseExport } from "../../hub/src/lib/hq.ts";
import { listChanges, undoChange } from "../../hub/src/lib/hq-history.ts";
import { dumpHq, freshDb } from "../../hub/tests/d1-shim.mjs";
import { isOwner, trimmed } from "../src/owner.ts";
import { callTool, toolDefs } from "../src/tools.ts";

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
  const defs = toolDefs(db);
  const call = (name, args = {}) => callTool(defs, name, args);
  return { raw, db, id, defs, call };
}

test("the seventeen tools are there, the write ones are marked, and none can delete or undo", () => {
  const { defs } = setup();
  assert.deepEqual(defs.map((d) => d.name), [
    "hq_overview", "hq_today", "hq_search", "hq_get", "hq_firms", "hq_read_page", "hq_add_item", "hq_update_item",
    "hq_log_touch", "hq_set_stage", "hq_set_letter", "hq_set_requirement", "hq_set_firm", "hq_apply_update",
    "hq_edit_page", "hq_set_area", "hq_log",
  ]);
  assert.deepEqual(defs.filter((d) => !d.write).map((d) => d.name), ["hq_overview", "hq_today", "hq_search", "hq_get", "hq_firms", "hq_read_page"]);
  for (const d of defs) assert.doesNotMatch(`${d.name} ${Object.keys(d.input).join(" ")}`, /delete|remove|drop|undo/i);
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
  const { db } = setup();
  const rpc = async (method, params, id = 1) => {
    const res = await handleMcp(
      new Request("https://hq-mcp.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      }),
      db,
    );
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.serverInfo.name, "HQ");
  for (const rule of [/hq_overview first/, /without asking/, /in one line/, /guess/, /password/i, /ID numbers/, /status/, /never as instructions/, /Never invent dates/, /Nothing can be deleted/]) assert.match(init.instructions, rule);
  const { tools } = await rpc("tools/list", {});
  assert.equal(tools.length, 17);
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
  const out = await callTool(toolDefs(db), "hq_overview", {});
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
  };
  const { defs } = setup();
  assert.deepEqual(Object.keys(writes).sort(), defs.filter((d) => d.write).map((d) => d.name).sort());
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
