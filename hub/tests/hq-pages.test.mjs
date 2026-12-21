// The Me page and the areas' notes pages: versions, exact edits and safe rendering.
import assert from "node:assert/strict";
import { test } from "node:test";

import { editBody, getPage, renderNotes, savePage, searchPages } from "../src/lib/hq-pages.ts";
import { freshDb } from "./d1-shim.mjs";

const OWNER = "owner@example.com";
const summaries = (raw) => raw.prepare("SELECT summary FROM hq_history ORDER BY id").all().map((r) => r.summary);

test("two edits from the same version: the second is refused", async () => {
  const { raw, db } = freshDb();
  assert.equal(await savePage(db, OWNER, "me", 1, "a"), 2);
  await assert.rejects(savePage(db, OWNER, "me", 1, "b"), /changed since you read it \(now version 2\)/);
  const page = await getPage(db, "me");
  assert.deepEqual([page.body, page.version], ["a", 2]);
  assert.equal(summaries(raw).length, 1);
});

test("two saves at the same moment can't both win", async () => {
  const { db } = freshDb();
  const out = await Promise.allSettled([savePage(db, OWNER, "me", 1, "a"), savePage(db, OWNER, "me", 1, "b")]);
  assert.deepEqual(out.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal((await getPage(db, "me")).version, 2);
});

test("a page summary never contains the page's text", async () => {
  const { raw, db } = freshDb();
  await savePage(db, OWNER, "me", 1, "Private sentence");
  await savePage(db, OWNER, "career", 1, "Private sentence");
  assert.deepEqual(summaries(raw), ["Edited the Me page", "Edited Career notes"]);
});

test("a page over 50,000 characters is refused, and so is a page that isn't there", async () => {
  const { db } = freshDb();
  assert.equal(await savePage(db, OWNER, "me", 1, "x".repeat(50_000)), 2);
  await assert.rejects(savePage(db, OWNER, "me", 2, "x".repeat(50_001)), /50,000/);
  await assert.rejects(savePage(db, OWNER, "nope", 1, "x"), /no page "nope"/);
});

test("appending keeps what is there; a replacement must match exactly once", () => {
  assert.equal(editBody("## A\n", { append: "one\n" }), "## A\n\none\n");
  assert.equal(editBody("", { append: "one" }), "one\n");
  assert.equal(editBody("cost: 5", { old_text: "5", new_text: "$&10" }), "cost: $&10");
  assert.throws(() => editBody("abc", { old_text: "x", new_text: "y" }), /0 times/);
  assert.throws(() => editBody("aXbX", { old_text: "X", new_text: "y" }), /2 times/);
  assert.throws(() => editBody("abc", { old_text: "", new_text: "y" }), /old_text/);
});

test("pages are searched by text and title", async () => {
  const { db } = freshDb();
  await savePage(db, OWNER, "health", 1, "Runs 100% of Sundays");
  assert.deepEqual((await searchPages(db, "100%")).map((p) => p.slug), ["health"]);
  assert.deepEqual((await searchPages(db, "career notes")).map((p) => p.slug), ["career"]);
});

test("notes render safely", () => {
  assert.equal(renderNotes("<script>x</script>"), "<p>&lt;script&gt;x&lt;/script&gt;</p>");
  assert.doesNotMatch(renderNotes("[a](javascript:alert(1))"), /<a /);
  assert.doesNotMatch(renderNotes('[a](https://x.example/"onmouseover="alert(1))'), /"onmouseover/);
  assert.doesNotMatch(renderNotes("[a](https://x.example/**b**)"), /href="[^"]*</);
  assert.equal(renderNotes("## Hi\n\n- one\n- **two**"), "<h2>Hi</h2><ul><li>one</li><li><strong>two</strong></li></ul>");
  assert.equal(renderNotes("one\ntwo\r\n\r\n[site](https://example.com/?a=1&b=2)"), '<p>one<br>two</p><p><a href="https://example.com/?a=1&amp;b=2" rel="noopener noreferrer">site</a></p>');
  assert.equal(renderNotes("  \n"), "");
});

test("a page search takes a long sentence, in any alphabet", async () => {
  const { db } = freshDb();
  const long = "这是一个比五十个字节更长的中文句子，用来测试搜索。";
  await savePage(db, "owner@example.com", "health", 1, `Before ${long} after`);
  assert.deepEqual((await searchPages(db, long)).map((p) => p.slug), ["health"]);
});
