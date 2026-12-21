// Which files HQ takes, and its limits. On its own so the browser can load it without the
// database code.

import { Invalid } from "./validate.ts";

export const MAX_BYTES = 25 * 1024 * 1024;
/** Readable text kept for one version, in characters. */
export const MAX_TEXT = 300_000;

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
