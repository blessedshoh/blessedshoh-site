// HQ's daily digest: what the Today page and the 08:00 email say, and when the email goes.
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDigest, digestHtml, digestSubject, digestText, isEmpty, needsYou, sendDigest } from "../src/lib/hq-digest.ts";
import { importSql, parseExport } from "../src/lib/hq.ts";
import { logTouch, markReferee, saveFirm, saveLetter } from "../src/lib/hq-track.ts";
import { freshDb } from "./d1-shim.mjs";

const TODAY = "2026-12-04"; // a Friday
const item = (id, over = {}) => ({ id, type: "application", title: id, status: "in_progress", ...over });
const dl = (deadline) => ({ dates: { deadline } });

function seeded(items) {
  const { raw, db } = freshDb();
  raw.exec(importSql(parseExport(JSON.stringify({ source: "career", items })), { overwrite: false, now: "2026-12-01 01:00:00" }));
  const id = (ext) => raw.prepare("SELECT id FROM hq_items WHERE ext_id = ?").get(ext).id;
  return { raw, db, id };
}
const titles = (entries) => entries.map((e) => e.title);
const emailed = (entries) => entries.filter((e) => e.inEmail).map((e) => e.title);

test("overdue: open items past their deadline; high priority goes in the email in full", async () => {
  const { db } = seeded([
    item("late-high", { ...dl("2026-12-01"), priority: "high" }),
    item("late-low", { ...dl("2026-12-02"), priority: "low" }),
    item("late-but-submitted", { ...dl("2026-12-01"), status: "submitted" }),
    item("contact-late", { ...dl("2026-12-01"), type: "contact", status: "submitted" }),
  ]);
  const d = await buildDigest(db, TODAY);
  assert.deepEqual(titles(d.overdue), ["late-high", "late-low"]);
  assert.deepEqual(emailed(d.overdue), ["late-high"]);
  assert.match(digestText(d, "https://hq.example"), /and 1 more overdue/);
});

test("due today, and deadline milestones at 14, 7, 3 and 1 days (the page shows the whole fortnight)", async () => {
  const { db } = seeded([
    item("today", dl("2026-12-04")),
    item("in-1", dl("2026-12-05")),
    item("in-3", dl("2026-12-07")),
    item("in-5", dl("2026-12-09")),
    item("in-7", dl("2026-12-11")),
    item("in-14", dl("2026-12-18")),
    item("in-15", dl("2026-12-19")),
  ]);
  const d = await buildDigest(db, TODAY);
  assert.deepEqual(titles(d.dueToday), ["today"]);
  assert.deepEqual(titles(d.comingUp), ["in-1", "in-3", "in-5", "in-7", "in-14"]);
  assert.deepEqual(emailed(d.comingUp), ["in-1", "in-3", "in-7", "in-14"]);
});

test("follow-ups due go in the email; contacts gone quiet only on the page", async () => {
  const { db, id } = seeded([
    item("contact-due", { ...dl("2026-12-04"), type: "contact", status: "submitted" }),
    item("contact-waiting", { ...dl("2026-12-08"), type: "contact", status: "submitted" }),
    item("contact-quiet", { type: "contact", status: "idea" }),
  ]);
  await logTouch(db, "owner", id("contact-quiet"), { day: "2026-11-20", channel: "email", direction: "out", summary: "" });
  await logTouch(db, "owner", id("contact-quiet"), { day: "2026-11-27", channel: "email", direction: "out", summary: "Follow-up" });
  const d = await buildDigest(db, TODAY);
  assert.deepEqual(emailed(d.followUps), ["contact-due"]);
  assert.deepEqual(titles(d.goneQuiet), ["contact-quiet"]);
  assert.deepEqual(emailed(d.goneQuiet), []);
});

test("letters: listed within 14 days, emailed at exactly 14 and 5 days and every day once late", async () => {
  const { db, id } = seeded([
    item("ref", { type: "contact", status: "idea" }),
    item("prog-14", { type: "program", ...dl("2026-12-18") }),
    item("prog-10", { type: "program", ...dl("2026-12-14") }),
    item("prog-5", { type: "program", ...dl("2026-12-09") }),
    item("prog-late", { type: "program", ...dl("2026-12-01") }),
    item("prog-done", { type: "program", ...dl("2026-12-09") }),
  ]);
  await markReferee(db, "owner", id("ref"), true);
  for (const p of ["prog-14", "prog-10", "prog-5", "prog-late"]) await saveLetter(db, "owner", id("ref"), id(p), { status: "requested" });
  await saveLetter(db, "owner", id("ref"), id("prog-done"), { status: "submitted" });
  const d = await buildDigest(db, TODAY);
  assert.deepEqual(titles(d.letters), ["ref for prog-late", "ref for prog-5", "ref for prog-10", "ref for prog-14"]);
  assert.deepEqual(emailed(d.letters), ["ref for prog-late", "ref for prog-5", "ref for prog-14"]);
});

test("tests waiting two days, and the last slot at a firm", async () => {
  const { raw, db } = seeded([
    item("hirevue", { status: "test", organization: "Example Bank" }),
    item("fresh-test", { status: "test" }),
    item("next-app", { status: "idea", organization: "Example Bank" }),
  ]);
  raw.exec("UPDATE hq_items SET updated_at = '2026-12-01 09:00:00' WHERE ext_id = 'hirevue'");
  raw.exec("UPDATE hq_items SET updated_at = '2026-12-03 09:00:00' WHERE ext_id = 'fresh-test'");
  await saveFirm(db, "owner", { name: "Example Bank", app_limit: 2, used_outside: 0, sponsorship: "unknown", notes: "" });
  const d = await buildDigest(db, TODAY);
  assert.deepEqual(titles(d.testsWaiting), ["hirevue"]);
  assert.deepEqual(titles(d.lastSlots), ["Example Bank"]);
  assert.equal(d.lastSlots[0].href, "/admin/hq/firms");
});

test("an empty day is empty, except Sunday's weekly review", async () => {
  const { db } = seeded([item("far", dl("2027-03-01"))]);
  const friday = await buildDigest(db, TODAY);
  assert.equal(friday.sunday, false);
  assert.equal(isEmpty(friday), true);
  const sunday = await buildDigest(db, "2026-12-06");
  assert.equal(sunday.sunday, true);
  assert.equal(isEmpty(sunday), false);
  assert.match(digestText(sunday, "https://hq.example"), /Weekly review/);
});

test("the subject counts what's overdue and due this week; the email links each item and escapes text", async () => {
  const { db, id } = seeded([
    item("late", { ...dl("2026-12-01"), priority: "high" }),
    item("soon", { ...dl("2026-12-07"), title: "<b>soon</b> & co" }),
    item("next-week", dl("2026-12-11")),
    item("later", dl("2026-12-18")),
  ]);
  const d = await buildDigest(db, TODAY);
  assert.equal(digestSubject(d), "HQ · Fri 4 Dec · 1 overdue, 2 due this week");
  const html = digestHtml(d, "https://hq.example");
  assert.match(html, new RegExp(`href="https://hq.example/admin/hq/items/${id("late")}"`));
  assert.match(html, /&lt;b&gt;soon&lt;\/b&gt; &amp; co/);
  assert.doesNotMatch(html, /<b>soon/);
});

function fakeEnv(db) {
  const sent = [];
  return { sent, env: { DB: db, HQ_EMAIL_TO: "owner@example.com", EMAIL: { send: async (m) => (sent.push(m), { messageId: "x" }) } } };
}

test("the daily email goes once per day, even if the job runs twice", async () => {
  const { db } = seeded([item("late", { ...dl("2026-12-01"), priority: "high" })]);
  const { sent, env } = fakeEnv(db);
  assert.equal(await sendDigest(env, TODAY, { manual: false }), "sent");
  assert.equal(await sendDigest(env, TODAY, { manual: false }), "already");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "owner@example.com");
  assert.equal(sent[0].from.email, "hq@blessedshoh.dev");
  assert.match(sent[0].text, /late/);
  // Sending by hand from the Today page always works and doesn't count as the daily one.
  assert.equal(await sendDigest(env, TODAY, { manual: true }), "sent");
  assert.equal(sent.length, 2);
});

test("no email on an empty day, none without setup, and a failed send can be retried", async () => {
  const { db } = seeded([item("far", dl("2027-03-01"))]);
  const { sent, env } = fakeEnv(db);
  assert.equal(await sendDigest(env, TODAY, { manual: false }), "empty");
  assert.equal(sent.length, 0);
  assert.equal(await sendDigest({ DB: db }, TODAY, { manual: false }), "not-configured");

  const failing = { ...env, EMAIL: { send: async () => { throw new Error("mail down"); } } };
  await assert.rejects(sendDigest(failing, "2026-12-06", { manual: false }), /mail down/);
  assert.equal(await sendDigest(env, "2026-12-06", { manual: false }), "sent");
});

test("30 days overdue still needs you; 31 days is probably out of date", async () => {
  const { db } = seeded([item("late", dl("2026-12-01")), item("old", dl("2026-11-30"))]);
  const d = await buildDigest(db, "2026-12-31");
  assert.deepEqual([titles(d.overdue), titles(d.outOfDate), needsYou(d)], [["late"], ["old"], 1]);
});

test("what needs you: a week of deadlines, follow-ups due and recent overdue items", async () => {
  const { db, id } = seeded([
    item("late", dl("2026-12-01")), item("today", dl(TODAY)), item("in-7", dl("2026-12-11")), item("in-8", dl("2026-12-12")),
    item("jane", { type: "contact", status: "idea" }),
  ]);
  await logTouch(db, "owner@example.com", id("jane"), { day: "2026-11-27", channel: "email", direction: "out", summary: "" });
  assert.equal(needsYou(await buildDigest(db, TODAY)), 4);
});
