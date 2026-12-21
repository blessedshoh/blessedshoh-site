// The addresses that take files in and send them out.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { saveVersion, sendFile, uploadFile } from "../src/lib/hq-files-http.ts";
import { isStoreOnly } from "../src/lib/hq-files.ts";
import { MAX_BYTES } from "../src/lib/hq-file-kinds.ts";
import { fakeBucket, freshDb } from "./d1-shim.mjs";

const OWNER = "owner@example.com";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function setup() {
  const { raw, db } = freshDb();
  raw.exec("INSERT INTO hq_items (id, source, ext_id, type, title, status) VALUES (1, 'manual', 'cv', 'document', 'CV', 'done'), (2, 'manual', 't', 'task', 'Example task', 'idea')");
  const bucket = fakeBucket();
  const count = (table) => raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return { raw, db, bucket, count };
}
const put = (bytes, headers = {}) => {
  const all = { "content-length": String(bytes.length), "x-hq-ext": "pdf", "x-hq-sha256": sha(bytes), ...headers };
  return new Request("https://hub.example/admin/hq/files/upload", { method: "PUT", body: bytes, headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)) });
};
const post = (body) => new Request("https://hub.example/admin/hq/files/versions", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

/** Uploads and saves as the page does, and gives back the answer. */
async function add(s, bytes, name, over = {}) {
  const up = await uploadFile(s.db, s.bucket, put(bytes, { "x-hq-ext": name.split(".").pop() }));
  const { key } = await up.json();
  const saved = await saveVersion(s.db, OWNER, post({ key, name, note: "", text: "", item: 1, ...over }));
  assert.equal(saved.status, 200);
  return saved.json();
}
const newest = (s) => String(s.raw.prepare("SELECT MAX(id) AS id FROM hq_files").get().id);

test("a file goes up, becomes a version, and comes back byte for byte", async () => {
  const s = setup();
  const bytes = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7) % 256);
  assert.deepEqual(await add(s, bytes, "cv.pdf", { note: "First", text: "Hello" }), { item: 1, number: 1, same: false, title: "CV", readable: false });
  assert.deepEqual({ ...s.raw.prepare("SELECT f.name, f.note, f.who, b.text FROM hq_files f JOIN hq_blobs b ON b.key = f.key").get() }, { name: "cv.pdf", note: "First", who: OWNER, text: "Hello" });
  const back = await sendFile(s.db, s.bucket, newest(s), false);
  assert.equal(back.status, 200);
  assert.deepEqual(new Uint8Array(await back.arrayBuffer()), bytes);

  const fresh = await add(s, bytes, "scan.pdf", { item: undefined, title: "Scan", area: "health", store_only: true });
  assert.equal(fresh.number, 1);
  assert.deepEqual({ ...s.raw.prepare("SELECT i.title, i.area, d.store_only FROM hq_items i JOIN hq_documents d ON d.item_id = i.id").get() }, { title: "Scan", area: "health", store_only: 1 });
});

test("an upload with no length, too big, empty, damaged or of another kind is refused", async () => {
  const s = setup();
  const bytes = new Uint8Array([1, 2, 3]);
  const bad = {
    "no length": { "content-length": null },
    "too big": { "content-length": String(MAX_BYTES + 1) },
    empty: { "content-length": "0" },
    "not a number": { "content-length": "3x" },
    damaged: { "x-hq-sha256": sha("other") },
    "no checksum": { "x-hq-sha256": null },
    "another kind": { "x-hq-ext": "html" },
    "no kind": { "x-hq-ext": null },
  };
  for (const [what, headers] of Object.entries(bad)) {
    const res = await uploadFile(s.db, s.bucket, put(bytes, headers));
    assert.equal(res.status, 400, what);
    assert.ok((await res.json()).problem.length > 10, what);
  }
  assert.equal(s.bucket.objects.size, 0);
});

test("a file is served as its own kind, under a safe name", async () => {
  const s = setup();
  const bytes = new Uint8Array([1]);
  const served = async (name, download = false, content = bytes) => {
    await add(s, content, name);
    const { headers } = await sendFile(s.db, s.bucket, newest(s), download);
    for (const [k, v] of headers) assert.doesNotMatch(v, /[\r\n]/, k);
    return headers;
  };
  const pdf = await served('CV "final"\r\nx: y 简历.pdf');
  assert.equal(pdf.get("content-type"), "application/pdf");
  assert.equal(pdf.get("x-content-type-options"), "nosniff");
  assert.equal(pdf.get("cache-control"), "no-store");
  assert.match(pdf.get("content-disposition"), /^inline; filename="[ -~]+"; filename\*=UTF-8''CV%20%22final%22%20x%3A%20y%20%E7%AE%80%E5%8E%86\.pdf$/);
  assert.doesNotMatch(/filename="(.*?)";/.exec(pdf.get("content-disposition"))[1], /["\\]/);
  assert.match((await served("letter.docx", false, new Uint8Array([2]))).get("content-disposition"), /^attachment; /);
  assert.match((await served("a.pdf", true, new Uint8Array([3]))).get("content-disposition"), /^attachment; /);
  assert.equal((await served("notes.md", false, new Uint8Array([4]))).get("content-type"), "text/plain; charset=utf-8");
  // Half of an emoji would make the header impossible to write.
  assert.match((await served("a\ud83db.txt", false, new Uint8Array([5]))).get("content-disposition"), /''ab\.txt$/);
});

test("a missing or unknown version is a 404, and so is one whose file is gone from storage", async () => {
  const s = setup();
  await add(s, new Uint8Array([1]), "cv.pdf");
  for (const id of ["", "abc", "1.5", "-1", "999", undefined]) {
    const res = await sendFile(s.db, s.bucket, id, false);
    assert.equal(res.status, 404, String(id));
    assert.ok((await res.json()).problem);
  }
  s.bucket.objects.clear();
  assert.equal((await sendFile(s.db, s.bucket, newest(s), false)).status, 404);
});

test("a bad request body is refused without a server error", async () => {
  const s = setup();
  const { key } = await (await uploadFile(s.db, s.bucket, put(new Uint8Array([1])))).json();
  const good = { key, name: "cv.pdf", note: "", text: "", item: 1 };
  const bad = ["not json", "null", "[]", { ...good, text: 5 }, { ...good, name: undefined }, { ...good, key: {} }, { ...good, item: "abc" }, { ...good, item: 0 },
    { ...good, item: 2 }, { ...good, item: undefined, title: "" }, { ...good, item: undefined }, { ...good, item: undefined, title: "X", store_only: "yes" }, { ...good, item: undefined, title: "X", area: 5 }];
  for (const body of bad) {
    const res = await saveVersion(s.db, OWNER, post(body));
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(typeof (await res.json()).problem, "string");
  }
  assert.equal(s.count("hq_files"), 0);
  assert.equal(s.count("hq_items"), 2);
});

test("saving again after a lost answer gives the same version, not a second document", async () => {
  const s = setup();
  const { key } = await (await uploadFile(s.db, s.bucket, put(new Uint8Array([1])))).json();
  const body = { key, name: "scan.pdf", note: "", text: "", title: "Scan" };
  const answers = [];
  for (let i = 0; i < 2; i++) answers.push(await (await saveVersion(s.db, OWNER, post(body))).json());
  assert.deepEqual(answers[1], answers[0]);
  // Changed their mind before trying again: store only counts, and the answer names the real document.
  const again = await (await saveVersion(s.db, OWNER, post({ ...body, title: "Scan 2", store_only: true }))).json();
  assert.deepEqual([again.title, again.number], ["Scan", 1]);
  assert.equal(await isStoreOnly(s.db, again.item), true);
  await saveVersion(s.db, OWNER, post({ ...body, store_only: false })); // never loosens it
  assert.equal(await isStoreOnly(s.db, again.item), true);
  assert.equal(s.count("hq_items"), 3);
  assert.equal(s.count("hq_files"), 1);
});
