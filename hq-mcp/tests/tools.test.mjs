// The HQ connector's tools, run against a fresh database with the hub's migrations.
import assert from "node:assert/strict";
import { test } from "node:test";

import { importSql, parseExport } from "../../hub/src/lib/hq.ts";
import { freshDb } from "../../hub/tests/d1-shim.mjs";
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

test("the twelve tools are there, the write ones are marked, and none can delete", () => {
  const { defs } = setup();
  assert.deepEqual(defs.map((d) => d.name), [
    "hq_today", "hq_search", "hq_get", "hq_firms", "hq_add_item", "hq_update_item",
    "hq_log_touch", "hq_set_stage", "hq_set_letter", "hq_set_requirement", "hq_set_firm", "hq_apply_update",
  ]);
  assert.deepEqual(defs.filter((d) => !d.write).map((d) => d.name), ["hq_today", "hq_search", "hq_get", "hq_firms"]);
  for (const d of defs) assert.doesNotMatch(`${d.name} ${Object.keys(d.input).join(" ")}`, /delete|remove|drop/i);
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
  const { tools } = await rpc("tools/list", {});
  assert.equal(tools.length, 12);
  assert.equal(tools.find((t) => t.name === "hq_get").annotations.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === "hq_set_firm").annotations.destructiveHint, false);
  const called = await rpc("tools/call", { name: "hq_search", arguments: { query: "Analyst" } });
  assert.match(called.content[0].text, /Analyst programme/);
  const refused = await rpc("tools/call", { name: "hq_get", arguments: { item: "nothing-here" } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /^Problem: /);
});
