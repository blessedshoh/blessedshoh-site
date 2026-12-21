// Takes the text out of a file, in the browser: the Worker's 10 ms of CPU wouldn't read one
// page. The PDF and Word libraries are large, so they load only when a file needs them.

import { FILE_TYPES, MAX_TEXT } from "./hq-file-kinds.ts";

export type Unreadable = "scan" | "locked" | "kind" | "failed";

export const READ_NOTES: Record<Unreadable, string> = {
  scan: "Claude can't read this one: it has no text, only pictures of pages.",
  locked: "Claude can't read this one: it is password-protected.",
  kind: "Claude can't read this one: it reads PDF, Word (.docx) and text files only.",
  failed: "Claude can't read this one: its text couldn't be taken out.",
};

/** One kind of line break, no control characters, no trailing spaces, at most one blank line in a row. */
export function tidyText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\ufeff]/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface PdfLibrary {
  getDocument(from: { data: Uint8Array }): {
    promise: Promise<{ numPages: number; getPage(n: number): Promise<{ getTextContent(): Promise<{ items: unknown[] }>; cleanup(): unknown }> }>;
    destroy(): Promise<void>;
  };
}
interface WordLibrary {
  extractRawText(from: { arrayBuffer: ArrayBuffer }): Promise<{ value: string }>;
}
interface Libraries {
  pdf(): Promise<PdfLibrary>;
  docx(): Promise<WordLibrary>;
}

const inBrowser: Libraries = {
  async pdf() {
    const [library, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
    library.GlobalWorkerOptions.workerSrc = worker.default;
    return library as unknown as PdfLibrary;
  },
  async docx() {
    const library = await import("mammoth");
    return ((library as { default?: unknown }).default ?? library) as WordLibrary;
  },
};

async function fromPdf(library: PdfLibrary, bytes: ArrayBuffer): Promise<string> {
  // A copy: the library hands the bytes to its worker, and the upload still needs them.
  const task = library.getDocument({ data: new Uint8Array(bytes.slice(0)) });
  try {
    const doc = await task.promise;
    let out = "";
    // One page past the limit is enough for the server to see that the text was cut.
    for (let n = 1; n <= doc.numPages && out.length <= MAX_TEXT; n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      out += `${(items as { str?: string; hasEOL?: boolean }[]).map((i) => (i.str ?? "") + (i.hasEOL ? "\n" : "")).join("")}\n\n`;
      page.cleanup();
    }
    return out;
  } finally {
    await task.destroy();
  }
}

/** A file's text, or why there is none. Never throws: a file that can't be read is still worth storing. */
export async function extractText(bytes: ArrayBuffer, ext: string, load: Libraries = inBrowser): Promise<{ text: string; why: "" | Unreadable }> {
  const kind = FILE_TYPES[ext]?.reads ?? null;
  if (kind === null) return { text: "", why: "kind" };
  try {
    if (kind === "text") return { text: tidyText(new TextDecoder().decode(bytes)), why: "" };
    if (kind === "docx") {
      const text = tidyText((await (await load.docx()).extractRawText({ arrayBuffer: bytes })).value);
      return { text, why: text ? "" : "scan" };
    }
    const text = tidyText(await fromPdf(await load.pdf(), bytes));
    // A scan can still carry a stray page number or stamp.
    return (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 20 ? { text: "", why: "scan" } : { text, why: "" };
  } catch (error) {
    return { text: "", why: (error as Error)?.name === "PasswordException" ? "locked" : "failed" };
  }
}
