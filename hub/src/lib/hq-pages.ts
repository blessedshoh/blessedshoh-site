// The Me page and each area's notes page: short Markdown that Claude reads first and both
// sides edit. An edit names the version it read, so two edits can't overwrite each other.

import { record } from "./hq-history.ts";
import { likePattern } from "./hq.ts";
import { Invalid } from "./validate.ts";

export interface Page {
  slug: string;
  /** Null for the Me page. */
  area: string | null;
  title: string;
  body: string;
  version: number;
  updated_at: string;
}

const MAX_BODY = 50_000;
const count = (n: number) => n.toLocaleString("en-US");

export async function getPage(db: D1Database, slug: string): Promise<Page | null> {
  return db.prepare("SELECT * FROM hq_pages WHERE slug = ?").bind(slug).first<Page>();
}

export async function searchPages(db: D1Database, q: string): Promise<Page[]> {
  const like = likePattern(q);
  const { results } = await db.prepare("SELECT * FROM hq_pages WHERE body LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\' ORDER BY slug").bind(like).all<Page>();
  return results;
}

/** Saves a page read at `version`. Refused if it has changed since. Returns the new version. */
export async function savePage(db: D1Database, who: string, slug: string, version: number, body: string): Promise<number> {
  const text = body.replace(/\r\n?/g, "\n");
  if (text.length > MAX_BODY) throw new Invalid(`The page would be ${count(text.length)} characters; the limit is ${count(MAX_BODY)}.`);
  const page = await getPage(db, slug);
  if (!page) throw new Invalid(`There is no page "${slug}" in HQ.`);
  const stale = (now: number) => new Invalid(`${page.title} changed since you read it (now version ${now}). Read it again, then make your change.`);
  if (page.version !== version) throw stale(page.version);
  // The version is checked again in the write itself: another save may land in between.
  const [saved] = await record(db, who, `Edited ${slug === "me" ? "the Me page" : page.title}`, [
    db
      .prepare("UPDATE hq_pages SET body = ?, version = version + 1, updated_at = datetime('now') WHERE slug = ? AND version = ? RETURNING version")
      .bind(text, slug, version),
  ]);
  const row = saved.results[0] as { version: number } | undefined;
  if (!row) throw stale((await getPage(db, slug))?.version ?? version);
  return row.version;
}

/** The body with text added at the end, or with one exact piece of text replaced. */
export function editBody(body: string, edit: { append: string } | { old_text: string; new_text: string }): string {
  if ("append" in edit) {
    const kept = body.trimEnd();
    return `${kept}${kept ? "\n\n" : ""}${edit.append.trim()}\n`;
  }
  if (!edit.old_text) throw new Invalid("old_text is empty; give the exact text to replace, or use append.");
  const parts = body.split(edit.old_text);
  if (parts.length !== 2) throw new Invalid(`old_text appears ${parts.length - 1} times on the page; it must appear exactly once.`);
  return parts.join(edit.new_text);
}

// --- rendering ---------------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const bold = (s: string) => esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

/** One line's text: https links and bold. Everything else is escaped. */
function inline(s: string): string {
  let out = "";
  let from = 0;
  for (const m of s.matchAll(/\[([^[\]]+)\]\((https:\/\/[^\s()]+)\)/g)) {
    out += `${bold(s.slice(from, m.index))}<a href="${esc(m[2])}" rel="noopener noreferrer">${bold(m[1])}</a>`;
    from = m.index + m[0].length;
  }
  return out + bold(s.slice(from));
}

/**
 * A page as HTML: headings, lists, paragraphs, bold and https links. The text may have come
 * from an email or a web page through Claude, so nothing else in it is treated as markup.
 */
export function renderNotes(markdown: string): string {
  const out: string[] = [];
  let list: { tag: string; items: string[] } | null = null;
  let para: string[] = [];
  const flush = () => {
    if (para.length > 0) out.push(`<p>${para.join("<br>")}</p>`);
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${i}</li>`).join("")}</${list.tag}>`);
    para = [];
    list = null;
  };
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    const item = /^(?:([-*])|\d{1,3}[.)])\s+(.+)$/.exec(line);
    if (!line) flush();
    else if (heading) {
      flush();
      const level = Math.max(2, heading[1].length);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (item) {
      const tag = item[1] ? "ul" : "ol";
      if (para.length > 0 || (list && (list as { tag: string }).tag !== tag)) flush();
      list ??= { tag, items: [] };
      list.items.push(inline(item[2]));
    } else {
      if (list) flush();
      para.push(inline(line));
    }
  }
  flush();
  return out.join("");
}
