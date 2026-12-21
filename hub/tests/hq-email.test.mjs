// HQ's email: a weekly summary on Sunday, and an alert before a deadline is missed.
import assert from "node:assert/strict";
import { test } from "node:test";

import { addJournal, setArea } from "../src/lib/hq-areas.ts";
import { saveItem, setStatus } from "../src/lib/hq-db.ts";
import { buildEmail, lastEmail, sendHqEmail } from "../src/lib/hq-email.ts";
import { listChanges, undoChange } from "../src/lib/hq-history.ts";
import { savePage } from "../src/lib/hq-pages.ts";
import { importSql, parseExport } from "../src/lib/hq.ts";
import { freshDb } from "./d1-shim.mjs";

const FRIDAY = "2026-12-04";
const SUNDAY = "2026-12-06";
const CHAT = "claude-connector";
const item = (id, over = {}) => ({ id, type: "application", title: id, status: "in_progress", ...over });
const dl = (deadline) => ({ dates: { deadline } });

function seeded(items) {
  const { raw, db } = freshDb();
  raw.exec(importSql(parseExport(JSON.stringify({ source: "career", items })), { overwrite: false, now: "2026-12-01 01:00:00" }));
  const id = (ext) => raw.prepare("SELECT id FROM hq_items WHERE ext_id = ?").get(ext).id;
  return { raw, db, id };
}
/** Dates every recorded change, so "this week" doesn't depend on the clock. */
const dated = (raw, at) => raw.prepare("UPDATE hq_history SET at = ?").run(at);

function fakeEnv(db) {
  const sent = [];
  return { sent, env: { DB: db, HQ_EMAIL_TO: "owner@example.com", EMAIL: { send: async (m) => (sent.push(m), { messageId: "x" }) } } };
}

test("alerts go 3 days and 1 day before, for things that close, unless low priority", async () => {
  const { db } = seeded([
    item("in-1", dl("2026-12-05")), item("in-2", dl("2026-12-06")), item("in-3", { ...dl("2026-12-07"), type: "exam" }), item("in-4", dl("2026-12-08")), item("in-7", dl("2026-12-11")),
    item("a-task", { ...dl("2026-12-05"), type: "task" }), item("low-one", { ...dl("2026-12-05"), priority: "low" }), item("sent-one", { ...dl("2026-12-05"), status: "submitted" }),
  ]);
  const e = await buildEmail(db, FRIDAY);
  assert.equal(e.kind, "alert");
  assert.equal(e.subject, "HQ · 2 deadlines close soon");
  assert.match(e.text, /in-1 closes tomorrow[\s\S]*in-3 is in 3 days/);
  assert.doesNotMatch(e.text, /in-2|in-4|in-7|a-task|low-one|sent-one/);
});

test("one alert names the item, and links to it", async () => {
  const { db, id } = seeded([item("msc", { ...dl("2026-12-07"), type: "program", title: "Example MSc" })]);
  const e = await buildEmail(db, FRIDAY);
  assert.equal(e.subject, "HQ · Example MSc closes in 3 days");
  assert.ok(e.html.includes(`https://blessedshoh.dev/admin/hq/items/${id("msc")}`));
});

test("a line break in a title never reaches the subject", async () => {
  const { raw, db } = seeded([item("msc", { ...dl("2026-12-07"), type: "program", title: "Example MSc" })]);
  raw.exec("UPDATE hq_items SET title = 'Example' || char(13, 10) || 'MSc'");
  assert.equal((await buildEmail(db, FRIDAY)).subject, "HQ · Example MSc closes in 3 days");
});

test("a quiet weekday sends nothing, even with overdue items", async () => {
  const { db } = seeded([item("late", { ...dl("2026-12-01"), priority: "high" }), item("far", dl("2027-03-01"))]);
  assert.equal(await buildEmail(db, FRIDAY), null);
  const { sent, env } = fakeEnv(db);
  assert.equal(await sendHqEmail(env, FRIDAY, { manual: false }), "empty");
  assert.equal(sent.length, 0);
});

test("Sunday always sends, even from an empty HQ, and says so plainly", async () => {
  const { db } = freshDb();
  const e = await buildEmail(db, SUNDAY);
  assert.equal(e.kind, "weekly");
  assert.equal(e.subject, "HQ · your week · 6 Dec");
  assert.match(e.text, /Career: no recent status\n  nothing recorded yet/);
  assert.match(e.text, /Nothing new this week/);
  assert.match(e.text, /Nothing in the next 30 days/);
  assert.doesNotMatch(e.text + e.html, /null|undefined|NaN/);
});

test("the weekly email: where each area stands, what Claude added, and the next 30 days", async () => {
  const { raw, db, id } = seeded([item("msc", { ...dl("2026-12-20"), type: "program", title: "Example MSc" }), item("app")]);
  await setArea(db, CHAT, "career", { status_line: "Round 1 is in", mood: "waiting" });
  await setArea(db, CHAT, "health", { status_line: "An old sentence", mood: "good" });
  raw.exec("UPDATE hq_areas SET status_at = '2026-12-05 03:00:00' WHERE id = 'career'; UPDATE hq_areas SET status_at = '2026-10-01 03:00:00' WHERE id = 'health'");
  dated(raw, "2026-11-28 03:00:00"); // before this week
  for (let i = 0; i < 25; i++) await setStatus(db, CHAT, id("app"), i % 2 ? "in_progress" : "submitted");
  await saveItem(db, "owner@example.com", null, { type: "task", title: "Mine", organization: "", status: "idea", priority: "medium", deadline: null, submitted: null, decision: null, event: null, details: "", next_action: "", links: [], source_chat: "", unconfirmed: 0 });
  raw.exec("UPDATE hq_history SET at = '2026-12-02 03:00:00' WHERE id > 2");
  const e = await buildEmail(db, SUNDAY);
  assert.match(e.text, /Career: waiting\. Round 1 is in\n  1 waiting · next: Example MSc, 20 Dec/);
  assert.match(e.text, /Health: no recent status/);
  assert.doesNotMatch(e.text, /An old sentence|"Mine"/);
  assert.equal(e.text.match(/Moved "app"/g).length, 20);
  assert.match(e.text, /and 5 more/);
  assert.match(e.text, /20 Dec: Example MSc/);
  assert.match(e.text, /https:\/\/blessedshoh\.dev\/admin\/hq$/);
});

test("a deadline on Sunday joins the weekly email instead of a second one", async () => {
  const { db } = seeded([item("msc", { ...dl("2026-12-07"), type: "program", title: "Example MSc" })]);
  const { sent, env } = fakeEnv(db);
  assert.equal(await sendHqEmail(env, SUNDAY, { manual: false }), "sent");
  assert.equal(await sendHqEmail(env, SUNDAY, { manual: false }), "already");
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /your week/);
  assert.ok(sent[0].text.indexOf("Example MSc closes tomorrow") < sent[0].text.indexOf("Career:"));
  assert.ok(sent[0].text.includes("Example MSc closes tomorrow"));
});

test("the weekly email never carries journal or page text", async () => {
  const { raw, db } = freshDb();
  await addJournal(db, CHAT, { area: "health", text: "Private sentence", day: "2026-12-01", milestone: false });
  await savePage(db, CHAT, "me", 1, "Private sentence");
  dated(raw, "2026-12-02 03:00:00");
  const e = await buildEmail(db, SUNDAY);
  assert.match(e.text, /Added a journal entry to Health/);
  assert.match(e.text, /Edited the Me page/);
  assert.doesNotMatch(e.text + e.html, /Private sentence/);
});

test("an undone change is not in the week's list", async () => {
  const { raw, db, id } = seeded([item("app")]);
  await setStatus(db, CHAT, id("app"), "submitted");
  await undoChange(db, "owner@example.com", (await listChanges(db))[0].batch);
  dated(raw, "2026-12-02 03:00:00");
  assert.match((await buildEmail(db, SUNDAY)).text, /Nothing new this week/);
});

test("names are escaped in the html", async () => {
  const { raw, db } = seeded([item("msc", { ...dl("2026-12-07"), title: "<b>soon</b> & co" })]);
  raw.exec("UPDATE hq_areas SET name = '<i>Health</i>' WHERE id = 'health'");
  for (const day of [FRIDAY, SUNDAY]) {
    const { html } = await buildEmail(db, day);
    assert.match(html, /&lt;b&gt;soon&lt;\/b&gt; &amp; co/);
    assert.doesNotMatch(html, /<b>soon|<i>Health/);
  }
});

test("the email goes once per day, even if the job runs twice; by hand it is always the weekly one", async () => {
  const { db } = seeded([item("msc", dl("2026-12-07"))]);
  const { sent, env } = fakeEnv(db);
  assert.equal(await sendHqEmail(env, FRIDAY, { manual: false }), "sent");
  assert.equal(await sendHqEmail(env, FRIDAY, { manual: false }), "already");
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].to, sent[0].from.email], ["owner@example.com", "hq@blessedshoh.dev"]);
  assert.equal((await lastEmail(db)).day, FRIDAY);
  assert.equal(await sendHqEmail(env, FRIDAY, { manual: true }), "sent");
  assert.match(sent[1].subject, /your week/);
});

test("no email without setup, and a failed send can be retried", async () => {
  const { db } = freshDb();
  const { env } = fakeEnv(db);
  assert.equal(await sendHqEmail({ DB: db }, SUNDAY, { manual: false }), "not-configured");
  const failing = { ...env, EMAIL: { send: async () => { throw new Error("mail down"); } } };
  await assert.rejects(sendHqEmail(failing, SUNDAY, { manual: false }), /mail down/);
  assert.equal(await sendHqEmail(env, SUNDAY, { manual: false }), "sent");
});

test("the weekly email says when the sweep has stopped", async () => {
  const { raw, db } = seeded([item("soon", dl("2026-12-05"))]);
  const swept = (day) => raw.prepare("INSERT OR REPLACE INTO hq_state (key, value) VALUES ('swept_to', ?)").run(String(Date.parse(`${day}T12:00:00Z`) / 1000));
  const text = async (day) => (await buildEmail(db, day)).text;
  assert.doesNotMatch(await text(SUNDAY), /Email last checked/); // never set up
  swept("2026-11-26");
  assert.doesNotMatch(await text(SUNDAY), /Email last checked/); // 10 days
  swept("2026-11-25");
  assert.match(await text(SUNDAY), /EMAIL CHECK\n- Email last checked 11 days ago\. The sweep may have stopped\./);
  assert.doesNotMatch(await text(FRIDAY), /Email last checked/); // an alert is only about deadlines
});
