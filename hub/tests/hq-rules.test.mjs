// HQ phase 2's pure rules: contact stages, the touch rules, reading contact details, and
// the importer seeding networking state for contacts.
import assert from "node:assert/strict";
import { test } from "node:test";

import { applyTouch, importSql, importStatements, parseContactDetails, parseExport, stageChange, stageFromStatus } from "../src/lib/hq.ts";
import { freshDb } from "./d1-shim.mjs";

const state = (stage, follow_up = null, follow_ups_sent = 0) => ({ stage, follow_up, follow_ups_sent });

test("a contact's imported status maps to a networking stage", () => {
  assert.equal(stageFromStatus("submitted"), "sent");
  assert.equal(stageFromStatus("interview"), "chat_booked");
  assert.equal(stageFromStatus("in_progress"), "replied");
  assert.equal(stageFromStatus("done"), "chat_done");
  assert.equal(stageFromStatus("idea"), "to_contact");
  assert.equal(stageFromStatus("researching"), "to_contact");
  assert.equal(stageFromStatus("dropped"), "no_reply");
});

test("email, connection and LinkedIn are read from a contact's details", () => {
  assert.deepEqual(parseContactDetails("Role: Analyst, Example Bank. Connection: Cold email. Email: a.b@example.com (guessed)."), {
    email: "a.b@example.com",
    connection: "Cold email",
    linkedin: "",
  });
  assert.deepEqual(parseContactDetails("Profile https://www.linkedin.com/in/jane-doe-123/ met at a fair"), {
    email: "",
    connection: "",
    linkedin: "https://www.linkedin.com/in/jane-doe-123/",
  });
  assert.deepEqual(parseContactDetails(""), { email: "", connection: "", linkedin: "" });
});

test("a first message sets the follow-up a week later", () => {
  assert.deepEqual(applyTouch(state("to_contact"), { day: "2026-12-04", direction: "out" }), state("sent", "2026-12-11", 0));
});

test("a message while waiting counts as the one follow-up", () => {
  assert.deepEqual(applyTouch(state("sent", "2026-12-11", 0), { day: "2026-12-11", direction: "out" }), state("sent", "2026-12-18", 1));
});

test("logging the first message twice on the same day is not a follow-up", () => {
  const once = applyTouch(state("to_contact"), { day: "2026-12-04", direction: "out" });
  assert.deepEqual(applyTouch(once, { day: "2026-12-04", direction: "out" }), state("sent", "2026-12-11", 0));
});

test("a reply moves the contact to replied and clears the follow-up", () => {
  assert.deepEqual(applyTouch(state("sent", "2026-12-11", 1), { day: "2026-12-06", direction: "in" }), state("replied", null, 1));
});

test("writing back after a reply waits a week for an answer, without counting a follow-up", () => {
  assert.deepEqual(applyTouch(state("replied"), { day: "2026-12-07", direction: "out" }), state("replied", "2026-12-14", 0));
});

test("a thank-you after a chat changes nothing", () => {
  assert.deepEqual(applyTouch(state("chat_done"), { day: "2026-12-07", direction: "out" }), state("chat_done"));
});

test("writing again to someone marked no reply starts over", () => {
  assert.deepEqual(applyTouch(state("no_reply", null, 1), { day: "2027-01-10", direction: "out" }), state("sent", "2027-01-17", 0));
});

test("moving to a stage that waits on nobody clears the follow-up", () => {
  assert.deepEqual(stageChange(state("sent", "2026-12-11", 1), "no_reply"), state("no_reply", null, 1));
  assert.deepEqual(stageChange(state("sent", "2026-12-11", 0), "replied"), state("replied", "2026-12-11", 0));
});

const contactExport = JSON.stringify({
  source: "career",
  items: [
    { id: "contact-jane-doe", type: "contact", title: "Jane Doe", status: "submitted", dates: { deadline: "2026-12-09" }, details: "Connection: Cold email. Email: jane@example.com." },
    { id: "app-one", type: "application", title: "Analyst", status: "in_progress" },
  ],
});

test("the importer seeds networking state for each contact, once", () => {
  const statements = importStatements(parseExport(contactExport), { overwrite: false, now: "2026-12-03 01:00:00" });
  assert.equal(statements.filter((s) => s.startsWith("INSERT OR IGNORE INTO hq_contacts")).length, 1);
  assert.ok(importSql(parseExport(contactExport), { overwrite: false, now: "2026-12-03 01:00:00" }).endsWith("\n"));

  const { raw } = freshDb();
  raw.exec(importSql(parseExport(contactExport), { overwrite: false, now: "2026-12-03 01:00:00" }));
  const row = raw.prepare("SELECT stage, follow_up, email, connection FROM hq_contacts").get();
  assert.deepEqual({ ...row }, { stage: "sent", follow_up: "2026-12-09", email: "jane@example.com", connection: "Cold email" });

  // A later import never overwrites what was changed in HQ.
  raw.exec("UPDATE hq_contacts SET stage = 'replied', follow_up = NULL");
  raw.exec(importSql(parseExport(contactExport), { overwrite: true, now: "2026-12-04 01:00:00" }));
  assert.equal(raw.prepare("SELECT stage FROM hq_contacts").get().stage, "replied");
});

// --- phase 2 forms ----------------------------------------------------------------------

import { cellFromForm, contactInfoFromForm, firmFromForm, letterFromForm, touchFromForm } from "../src/lib/hq.ts";

const form = (entries) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};

test("form checks: cells, letters, touches, firms and contact details", () => {
  assert.deepEqual(cellFromForm(form({ requirement: "optional", status: "drafting", note: " template " })), { requirement: "optional", status: "drafting", note: "template" });
  assert.throws(() => cellFromForm(form({ requirement: "maybe", status: "ready" })), /required/);

  // Only the fields present change, so a "Reminder sent" button can send one date.
  assert.deepEqual(letterFromForm(form({ reminded_on: "2026-12-10" })), { reminded_on: "2026-12-10" });
  assert.deepEqual(letterFromForm(form({ status: "agreed", due: "" })), { status: "agreed", due: null });
  assert.throws(() => letterFromForm(form({ due: "2026-02-30" })), /real calendar day/);

  assert.deepEqual(touchFromForm(form({ direction: "out", channel: "linkedin", day: "", summary: "Invite" }), "2026-12-04"), {
    day: "2026-12-04", channel: "linkedin", direction: "out", summary: "Invite",
  });
  assert.throws(() => touchFromForm(form({ direction: "sideways" }), "2026-12-04"), /wrote to them/);

  assert.deepEqual(firmFromForm(form({ name: " Example Bank ", app_limit: "3", used_outside: "", sponsorship: "no", notes: "" })), {
    name: "Example Bank", app_limit: 3, used_outside: 0, sponsorship: "no", notes: "",
  });
  assert.equal(firmFromForm(form({ name: "X", app_limit: "" })).app_limit, null);
  assert.throws(() => firmFromForm(form({ name: "X", app_limit: "-1" })), /whole number/);

  assert.throws(() => contactInfoFromForm(form({ email: "not an email" })), /email address/);
  assert.throws(() => contactInfoFromForm(form({ email: "", linkedin: "javascript:alert(1)" })), /https/);
});

import { followUpState } from "../src/lib/hq.ts";

test("a contact is due a follow-up once, then goes quiet", () => {
  const today = "2026-12-11";
  assert.equal(followUpState(state("sent", "2026-12-11", 0), today), "due");
  assert.equal(followUpState(state("sent", "2026-12-12", 0), today), "waiting");
  assert.equal(followUpState(state("sent", "2026-12-11", 1), today), "quiet");
  assert.equal(followUpState(state("replied", "2026-12-10", 3), today), "due");
  assert.equal(followUpState(state("chat_booked", "2026-12-01", 0), today), null);
  assert.equal(followUpState(state("sent", null, 0), today), null);
});
