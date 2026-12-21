// Files in HQ. A document is an HQ item; its files are numbered versions that are only ever
// added. The bytes are in the private R2 bucket under a random key, the text the browser took
// out of them in hq_blobs, and the versions (what the history and undo cover) in hq_files.

import { mustBeArea } from "./hq-db.ts";
import { record } from "./hq-history.ts";
import { mustBe } from "./hq-track.ts";
import { containsSql, manualId, type Status } from "./hq.ts";
import { Invalid } from "./validate.ts";

export const MAX_BYTES = 25 * 1024 * 1024;
/** Readable text kept for one version, in characters. */
export const MAX_TEXT = 300_000;
const MAX_NAME = 200;
const MAX_NOTE = 500;

export interface FileType {
  /** What the file is served as. Never taken from the browser. */
  mime: string;
  label: string;
  /** Opens in the browser; the others download. */
  inline: boolean;
  /** How its text is taken out; null when it can't be. */
  reads: "pdf" | "docx" | "text" | null;
}

const image = (mime: string, inline = true): FileType => ({ mime, label: "Image", inline, reads: null });
const TEXT = "text/plain; charset=utf-8";
export const FILE_TYPES: Record<string, FileType> = {
  pdf: { mime: "application/pdf", label: "PDF", inline: true, reads: "pdf" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "Word", inline: false, reads: "docx" },
  doc: { mime: "application/msword", label: "Word (old)", inline: false, reads: null },
  txt: { mime: TEXT, label: "Text", inline: true, reads: "text" },
  md: { mime: TEXT, label: "Markdown", inline: true, reads: "text" },
  png: image("image/png"),
  jpg: image("image/jpeg"),
  jpeg: image("image/jpeg"),
  webp: image("image/webp"),
  gif: image("image/gif"),
  heic: image("image/heic", false),
};

/** A file name's extension, if HQ takes that kind of file. */
export function extOf(name: string): string {
  const ext = /[^/\\]\.([a-z0-9]+)$/i.exec(name.trim())?.[1].toLowerCase() ?? "";
  if (!Object.hasOwn(FILE_TYPES, ext)) throw new Invalid(`HQ takes these files: ${Object.keys(FILE_TYPES).map((e) => `.${e}`).join(", ")}.`);
  return ext;
}

/** A file name fit to show and to download under: one line, no folders, at most 200 characters. */
function cleanName(name: string): string {
  const flat = name.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/^.*[/\\]/, "").trim();
  const ext = extOf(flat);
  return flat.length <= MAX_NAME ? flat : `${cut(flat, MAX_NAME - ext.length - 1)}.${ext}`;
}

/** The first `max` characters, never half of a pair. */
const cut = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max).replace(/[\ud800-\udbff]$/, ""));

// --- storing ---------------------------------------------------------------------------------------

/**
 * Puts a file in the bucket and returns its key. The bytes are streamed, never read here: the
 * sender gives the size and checksum, and R2 checks them. The file is noted in hq_blobs before it
 * is sent, so one that never becomes a version is found and cleared by pruneFiles().
 */
export async function storeFile(db: D1Database, bucket: R2Bucket, f: { ext: string; size: number; sha256: string; body: ReadableStream | string }): Promise<string> {
  if (!Object.hasOwn(FILE_TYPES, f.ext)) extOf(`file.${f.ext}`);
  if (!Number.isInteger(f.size) || f.size <= 0) throw new Invalid("The file is empty.");
  if (f.size > MAX_BYTES) throw new Invalid(`The file is ${(f.size / 1024 / 1024).toFixed(1)} MB; the limit is ${MAX_BYTES / 1024 / 1024} MB.`);
  if (!/^[0-9a-f]{64}$/.test(f.sha256)) throw new Invalid("The file's checksum is missing. Try again.");
  const key = crypto.randomUUID();
  await db.prepare("INSERT INTO hq_blobs (key, ext, size, sha256) VALUES (?, ?, ?, ?)").bind(key, f.ext, f.size, f.sha256).run();
  let size: number;
  try {
    size = (await bucket.put(key, f.body, { sha256: f.sha256, httpMetadata: { contentType: FILE_TYPES[f.ext].mime } })).size;
  } catch (error) {
    console.error("HQ file upload failed", error);
    throw new Invalid("The file didn't arrive in one piece. Try again.");
  }
  if (size !== f.size) throw new Invalid("The file didn't arrive in one piece. Try again.");
  return key;
}

/** An existing document, or a new one made together with its first file. */
export type Target = { item: number } | { title: string; area?: string; storeOnly?: boolean; status?: Status };

export interface Added {
  item: number;
  /** hq_files.id */
  id: number;
  number: number;
  /** True when the file is the one already there as the newest version, so nothing was added. */
  same: boolean;
}

/** Makes a stored file the next version of a document. */
export async function addVersion(db: D1Database, who: string, to: Target, f: { key: string; name: string; note?: string; text: string }): Promise<Added> {
  const name = cleanName(f.name);
  const note = (f.note ?? "").trim();
  if (note.length > MAX_NOTE) throw new Invalid(`The note must be ${MAX_NOTE} characters or fewer.`);
  const blob = await db
    .prepare("SELECT sha256, EXISTS (SELECT 1 FROM hq_files f WHERE f.key = b.key) AS used FROM hq_blobs b WHERE key = ?")
    .bind(f.key)
    .first<{ sha256: string; used: number }>();
  if (!blob || blob.used) throw new Invalid("That upload was not found. Upload the file again.");

  const trimmed = f.text.trim();
  const text = cut(trimmed, MAX_TEXT);
  const saveText = db
    .prepare("UPDATE hq_blobs SET text = ?, text_state = ? WHERE key = ?")
    .bind(text, text === "" ? "none" : text.length < trimmed.length ? "cut" : "ok", f.key);
  const insert = (itemSql: string, ...binds: (string | number)[]) =>
    db
      .prepare(
        `INSERT INTO hq_files (item_id, number, key, name, note, who)
         SELECT i.id, (SELECT COALESCE(MAX(number), 0) + 1 FROM hq_files WHERE item_id = i.id), ?, ?, ?, ? FROM hq_items i WHERE ${itemSql}
         RETURNING id, item_id, number`,
      )
      .bind(f.key, name, note, who, ...binds);
  const added = (row: unknown): Added => {
    const r = row as { id: number; item_id: number; number: number };
    return { item: r.item_id, id: r.id, number: r.number, same: false };
  };

  if ("item" in to) {
    const doc = await mustBe(db, to.item, ["document"], "a document");
    const newest = await db
      .prepare("SELECT f.id, f.number, b.sha256 FROM hq_files f JOIN hq_blobs b ON b.key = f.key WHERE f.item_id = ? ORDER BY f.number DESC LIMIT 1")
      .bind(doc.id)
      .first<{ id: number; number: number; sha256: string }>();
    if (newest?.sha256 === blob.sha256) return { item: doc.id, id: newest.id, number: newest.number, same: true };
    const [, row] = await record(db, who, `Added version ${(newest?.number ?? 0) + 1} of "${doc.title}"`, [saveText, insert("i.id = ?", doc.id)]);
    return added(row.results[0]);
  }

  const title = to.title.trim();
  if (!title) throw new Invalid("Give the document a title.");
  if (title.length > 300) throw new Invalid("The title must be 300 characters or fewer.");
  const area = to.area ?? "career";
  await mustBeArea(db, area);
  const extId = manualId();
  const results = await record(db, who, `Added the document "${title}"`, [
    db
      .prepare("INSERT INTO hq_items (source, ext_id, type, title, status, area, edited_at) VALUES ('manual', ?, 'document', ?, ?, ?, datetime('now'))")
      .bind(extId, title, to.status ?? "done", area),
    db.prepare("INSERT INTO hq_documents (item_id, store_only) SELECT id, ? FROM hq_items WHERE source = 'manual' AND ext_id = ?").bind(to.storeOnly ? 1 : 0, extId),
    saveText,
    insert("i.source = 'manual' AND i.ext_id = ?", extId),
  ]);
  return added(results[3].results[0]);
}

/** Hides a document's files from the connector, or shows them again. Only the site calls this. */
export async function setStoreOnly(db: D1Database, who: string, item: number, on: boolean): Promise<void> {
  const it = await db
    .prepare("SELECT title, type = 'document' OR EXISTS (SELECT 1 FROM hq_files WHERE item_id = i.id) AS has FROM hq_items i WHERE id = ?")
    .bind(item)
    .first<{ title: string; has: number }>();
  if (!it?.has) throw new Invalid("Only a document can be store only.");
  await record(db, who, on ? `"${it.title}" is now store only` : `Claude can read "${it.title}" again`, [
    db.prepare("INSERT INTO hq_documents (item_id, store_only) VALUES (?, ?) ON CONFLICT (item_id) DO UPDATE SET store_only = excluded.store_only").bind(item, on ? 1 : 0),
  ]);
}

// --- the owner's view --------------------------------------------------------------------------------

export interface FileVersion {
  id: number;
  item_id: number;
  number: number;
  name: string;
  ext: string;
  size: number;
  note: string;
  who: string;
  created_at: string;
  /** "cut": only the first part is readable. "none": Claude can't read it. */
  text_state: "ok" | "cut" | "none";
  text_length: number;
}

// Never the text itself: it can be long, and a list doesn't need it.
const VERSION = `f.id, f.item_id, f.number, f.name, b.ext, b.size, f.note, f.who, f.created_at, b.text_state, length(b.text) AS text_length
  FROM hq_files f JOIN hq_blobs b ON b.key = f.key`;
const NEWEST = "f.number = (SELECT MAX(n.number) FROM hq_files n WHERE n.item_id = f.item_id)";

/** A document's versions, newest first. */
export async function versions(db: D1Database, item: number): Promise<FileVersion[]> {
  return (await db.prepare(`SELECT ${VERSION} WHERE f.item_id = ? ORDER BY f.number DESC`).bind(item).all<FileVersion>()).results;
}

export interface DocumentRow {
  id: number;
  title: string;
  area: string;
  status: Status;
  store_only: boolean;
  /** How many versions there are. */
  versions: number;
  latest: FileVersion | null;
}

/** Document items with their newest version: the latest file first, then those without one by title. */
export async function listDocuments(db: D1Database, opts: { area?: string; withFiles?: boolean } = {}): Promise<DocumentRow[]> {
  const [items, newest] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT i.id, i.title, i.area, i.status, COALESCE(d.store_only, 0) AS store_only, (SELECT COUNT(*) FROM hq_files f WHERE f.item_id = i.id) AS versions
         FROM hq_items i LEFT JOIN hq_documents d ON d.item_id = i.id WHERE i.type = 'document' ${opts.area ? "AND i.area = ?" : ""} ORDER BY i.title`,
      )
      .bind(...(opts.area ? [opts.area] : [])),
    db.prepare(`SELECT ${VERSION} WHERE ${NEWEST}`),
  ]);
  const latest = new Map((newest.results as unknown as FileVersion[]).map((v) => [v.item_id, v]));
  const rows = (items.results as unknown as (Omit<DocumentRow, "store_only" | "latest"> & { store_only: number })[])
    .map((r) => ({ ...r, store_only: r.store_only === 1, latest: latest.get(r.id) ?? null }))
    .filter((r) => !opts.withFiles || r.latest);
  const when = (r: DocumentRow) => r.latest?.created_at ?? "";
  return rows.sort((a, b) => (when(a) < when(b) ? 1 : when(a) > when(b) ? -1 : 0));
}

// --- what the connector may see --------------------------------------------------------------------
// Everything below leaves out a store-only document's files. The connector must use only these.

export async function isStoreOnly(db: D1Database, item: number): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM hq_documents WHERE item_id = ? AND store_only = 1").bind(item).first()) !== null;
}

export async function readableVersions(db: D1Database, item: number): Promise<FileVersion[]> {
  return (await isStoreOnly(db, item)) ? [] : versions(db, item);
}

/** Part of a version's text: `max` characters starting at `from`. `next` is where to read on, or null at the end. */
export async function readText(db: D1Database, item: number, number: number | null, from: number, max: number): Promise<{ version: FileVersion; text: string; next: number | null }> {
  if (await isStoreOnly(db, item)) throw new Invalid("The owner keeps this document store only, so its files can't be opened from here.");
  const list = await versions(db, item);
  if (list.length === 0) throw new Invalid("This document has no file yet.");
  const version = number === null ? list[0] : list.find((v) => v.number === number);
  if (!version) throw new Invalid(`There is no version ${number}. The versions are ${list.map((v) => v.number).join(", ")}.`);
  const part = await db
    .prepare("SELECT substr(b.text, ?, ?) AS text FROM hq_files f JOIN hq_blobs b ON b.key = f.key WHERE f.id = ?")
    .bind(from + 1, max, version.id)
    .first<{ text: string }>();
  return { version, text: part?.text ?? "", next: from + max < version.text_length ? from + max : null };
}

/** Documents whose newest version has these words in its text, file name or note. At most 10. */
export async function searchTexts(db: D1Database, q: string, area?: string): Promise<{ item: number; title: string; number: number; excerpt: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT i.id AS item, i.title, f.number,
       CASE WHEN instr(lower(b.text), lower(?1)) > 0 THEN substr(b.text, MAX(1, instr(lower(b.text), lower(?1)) - 80), 160 + length(?1))
            ELSE f.name || CASE WHEN f.note = '' THEN '' ELSE ': ' || f.note END END AS excerpt
       FROM hq_files f JOIN hq_blobs b ON b.key = f.key JOIN hq_items i ON i.id = f.item_id
       WHERE ${NEWEST} AND NOT EXISTS (SELECT 1 FROM hq_documents d WHERE d.item_id = i.id AND d.store_only = 1)
       ${area ? "AND i.area = ?3" : ""} AND ${containsSql("b.text", "f.name", "f.note").replace("lower(?)", "lower(?2)")}
       ORDER BY f.created_at DESC, f.id DESC LIMIT 10`,
    )
    .bind(q, q, ...(area ? [area] : []))
    .all<{ item: number; title: string; number: number; excerpt: string }>();
  return results.map((r) => ({ ...r, excerpt: r.excerpt.replace(/\s+/g, " ").trim() }));
}
