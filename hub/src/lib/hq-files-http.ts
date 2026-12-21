// The addresses under /admin/hq/files that take files in and send them out. The upload page
// sends the bytes first (uploadFile) and then says what they are (saveVersion). Kept apart from
// the routes so the tests can call them.

import { FILE_TYPES } from "./hq-file-kinds.ts";
import { addVersion, storeFile, type Target } from "./hq-files.ts";
import { Invalid } from "./validate.ts";

/** The most a saveVersion body can need: MAX_TEXT characters, with room for JSON's escapes. */
const MAX_BODY = 2_500_000;

const refuse = (problem: string, status: number) => Response.json({ problem }, { status });

/** Runs a handler, turning a refusal into words the page can show. */
async function answer(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    return refuse(error.message, 400);
  }
}

/** PUT: the raw file as the body. Answers { key }. The body is streamed on, never read here. */
export const uploadFile = (db: D1Database, bucket: R2Bucket, request: Request): Promise<Response> =>
  answer(async () => {
    const length = request.headers.get("content-length") ?? "";
    if (!/^\d+$/.test(length)) throw new Invalid("The file's size is missing. Try again.");
    const key = await storeFile(db, bucket, {
      ext: request.headers.get("x-hq-ext") ?? "",
      size: Number(length),
      sha256: request.headers.get("x-hq-sha256") ?? "",
      body: request.body ?? "",
    });
    return Response.json({ key });
  });

function target(body: Record<string, unknown>): Target {
  if (body.item !== undefined) {
    if (!Number.isInteger(body.item) || (body.item as number) < 1) throw new Invalid("Pick a document.");
    return { item: body.item as number };
  }
  const { title, area, store_only: storeOnly } = body;
  if (typeof title !== "string") throw new Invalid("Give the document a title.");
  if (area !== undefined && typeof area !== "string") throw new Invalid("Pick an area.");
  if (storeOnly !== undefined && typeof storeOnly !== "boolean") throw new Invalid("Store only is on or off.");
  return { title, area, storeOnly };
}

/** POST: makes an uploaded file a version of a document. Answers { item, number, same, title, readable }: see Added. */
export const saveVersion = (db: D1Database, who: string, request: Request): Promise<Response> =>
  answer(async () => {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) throw new Invalid("That is too much text.");
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (typeof body !== "object" || body === null) throw new Invalid("The request couldn't be read. Try again.");
    const { key, name, note = "", text } = body;
    if (typeof key !== "string" || typeof name !== "string" || typeof note !== "string" || typeof text !== "string") {
      throw new Invalid("The request couldn't be read. Try again.");
    }
    const { item, number, same, title, readable } = await addVersion(db, who, target(body), { key, name, note, text });
    return Response.json({ item, number, same, title, readable });
  });

/** Percent-encoded for a header's filename*, which allows fewer characters than a web address. */
const encodeName = (name: string) => encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** GET: one version's file, opened in the browser where it can be, or downloaded. */
export async function sendFile(db: D1Database, bucket: R2Bucket, id: string | undefined, download: boolean): Promise<Response> {
  const row = /^\d{1,15}$/.test(id ?? "")
    ? await db.prepare("SELECT f.name, b.key, b.ext FROM hq_files f JOIN hq_blobs b ON b.key = f.key WHERE f.id = ?").bind(Number(id)).first<{ name: string; key: string; ext: string }>()
    : null;
  if (!row) return refuse("There is no such file.", 404);
  const file = await bucket.get(row.key);
  if (!file) return refuse("This file is missing from storage.", 404);
  const type = FILE_TYPES[row.ext];
  const plain = row.name.replace(/[^ -~]|["\\%]/g, "_");
  return new Response(file.body, {
    headers: {
      "content-type": type.mime,
      "content-disposition": `${type.inline && !download ? "inline" : "attachment"}; filename="${plain}"; filename*=UTF-8''${encodeName(row.name)}`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
