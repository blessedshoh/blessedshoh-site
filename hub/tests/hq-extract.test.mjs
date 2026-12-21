// Taking the text out of uploaded files. In the browser the libraries load themselves; here
// they are given in their Node form.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import mammoth from "mammoth";

import { READ_NOTES, extractText, tidyText } from "../src/lib/hq-extract.ts";
import { MAX_TEXT } from "../src/lib/hq-file-kinds.ts";

const load = {
  pdf: () => import("pdfjs-dist/legacy/build/pdf.mjs"),
  docx: async () => ({ extractRawText: ({ arrayBuffer }) => mammoth.extractRawText({ buffer: Buffer.from(arrayBuffer) }) }),
};
const buffer = (bytes) => new Uint8Array(bytes).buffer;
const fixture = (name) => buffer(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

test("text comes out of a PDF and a Word file with its paragraphs apart", async () => {
  assert.deepEqual(await extractText(fixture("example.pdf"), "pdf", load), {
    text: "Jane Example\nSecond paragraph of the first page.\n\nThe second page is about Example Bank.",
    why: "",
  });
  assert.deepEqual(await extractText(fixture("example.docx"), "docx", load), { text: "Jane Example\n\nSecond paragraph, in Word.", why: "" });
});

test("a scan, a locked PDF, an old Word file, an image and a broken file each say why", async () => {
  const why = async (bytes, ext) => {
    const r = await extractText(bytes, ext, load);
    assert.equal(r.text, "");
    return r.why;
  };
  assert.equal(await why(fixture("scan.pdf"), "pdf"), "scan");
  assert.equal(await why(fixture("locked.pdf"), "pdf"), "locked");
  assert.equal(await why(buffer([1, 2]), "doc"), "kind");
  assert.equal(await why(buffer([1, 2]), "png"), "kind");
  assert.equal(await why(buffer([1, 2]), "pdf"), "failed");
  assert.equal(await why(buffer([1, 2]), "docx"), "failed");
  for (const note of Object.values(READ_NOTES)) assert.match(note, /^Claude can't read this one: .+\.$/);
});

test("a very long PDF stops at the limit instead of reading every page", async () => {
  let read = 0;
  const page = { getTextContent: async () => ({ items: [{ str: "x".repeat(1_000), hasEOL: false }] }), cleanup() {} };
  const pdf = async () => ({
    getDocument: () => ({ promise: Promise.resolve({ numPages: 5_000, getPage: async () => (read++, page) }), destroy: async () => {} }),
  });
  const { text } = await extractText(buffer([1]), "pdf", { ...load, pdf });
  assert.ok(text.length > MAX_TEXT, "long enough for the server to mark it as cut");
  assert.ok(read <= 302, `read ${read} pages`);
});

test("text files keep Chinese and drop control characters", async () => {
  const bytes = new TextEncoder().encode("\uFEFF简历\r\n\r\n\r\n\r\nLine\u0000 two\r\n");
  assert.deepEqual(await extractText(buffer(bytes), "md", load), { text: "简历\n\nLine two", why: "" });
  assert.equal(tidyText("a \n\n\n b\t\u0007c"), "a\n\n b\tc");
});

test("a long PDF full of blanks isn't taken for a complete one", async () => {
  const page = { getTextContent: async () => ({ items: [{ str: `${"x".repeat(2_500)}${" ".repeat(100)}`, hasEOL: true }] }), cleanup() {} };
  const pdf = async () => ({ getDocument: () => ({ promise: Promise.resolve({ numPages: 300, getPage: async () => page }), destroy: async () => {} }) });
  assert.ok((await extractText(buffer([1]), "pdf", { ...load, pdf })).text.length > MAX_TEXT);
});

test("Chinese text files are read whichever way they were saved", async () => {
  const read = async (bytes) => extractText(buffer(bytes), "txt", load);
  const good = { text: "简历 CV", why: "" };
  assert.deepEqual(await read([0xbc, 0xf2, 0xc0, 0xfa, 0x20, 0x43, 0x56]), good); // GBK
  assert.deepEqual(await read([0xff, 0xfe, ...Buffer.from("简历 CV", "utf16le")]), good);
  assert.deepEqual(await read([0xfe, 0xff, ...Buffer.from("简历 CV", "utf16le").swap16()]), good);
  assert.deepEqual(await read([0xff, 0xff, 0xff]), { text: "", why: "failed" });
});

test("a reader that doesn't load is not blamed on the file", async () => {
  const gone = async () => { throw new TypeError("Failed to fetch dynamically imported module"); };
  for (const ext of ["pdf", "docx"]) await assert.rejects(extractText(buffer([1]), ext, { pdf: gone, docx: gone }), /dynamically imported/);
});
