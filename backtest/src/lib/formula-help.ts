// Help inside the formula box: suggestions for the name being typed, a description of the
// name under the pointer, where an error points, and the guide entry it links to. Everything
// is read from the language snapshot; nothing here parses or evaluates a formula.
import { anchor, field, lookback, names, operator } from "./language.ts";

const WORD = /[A-Za-z0-9_]/;
const isWord = (ch: string | undefined): boolean => ch !== undefined && WORD.test(ch);
const isName = (word: string): boolean => /^[A-Za-z_]/.test(word);

/** The word around `caret` (a UTF-16 index, as an input's selectionStart), when it is a name. */
export function typingAt(text: string, caret: number): { start: number; end: number; prefix: string } | null {
  if (caret < 0 || caret > text.length) return null;
  let start = caret;
  while (start > 0 && isWord(text[start - 1])) start--;
  let end = caret;
  while (end < text.length && isWord(text[end])) end++;
  const prefix = text.slice(start, caret);
  if (prefix === "" || !isName(prefix)) return null;
  return { start, end, prefix };
}

/** The names that start with `prefix` (any case), in the language's order; none for a complete name. */
export function suggestions(prefix: string, all: readonly string[] = names(), limit = 8): string[] {
  const p = prefix.toLowerCase();
  if (p === "") return [];
  const found = all.filter((n) => n.toLowerCase().startsWith(p));
  if (found.length === 1 && found[0].toLowerCase() === p) return [];
  return found.slice(0, limit);
}

/** The text with the word [start, end) replaced by `name`; an operator gets "(" unless one follows. */
export function applySuggestion(text: string, word: { start: number; end: number }, name: string, isOperator: boolean): { text: string; caret: number } {
  const after = text.slice(word.end);
  const bracket = isOperator && !after.startsWith("(") ? "(" : "";
  const inserted = name + bracket;
  const caret = word.start + inserted.length + (isOperator && bracket === "" ? 1 : 0);
  return { text: text.slice(0, word.start) + inserted + after, caret };
}

/** The name covering the character at `index` (UTF-16), or null for anything else. */
export function nameUnder(text: string, index: number): string | null {
  if (!Number.isInteger(index) || index < 0 || index >= text.length || !isWord(text[index])) return null;
  let start = index;
  while (start > 0 && isWord(text[start - 1])) start--;
  let end = index + 1;
  while (end < text.length && isWord(text[end])) end++;
  const word = text.slice(start, end);
  return isName(word) ? word : null;
}

/** A name's entry, for the hover and the help line: its signature and one sentence. */
export function describe(name: string): { name: string; signature: string; text: string } | null {
  const f = field(name);
  if (f) return { name, signature: name, text: `${f.description} (${f.unit}). Lookback: ${f.lookback}.` };
  const o = operator(name);
  if (o) return { name, signature: `${name}(${o.args.join(", ")})`, text: `${o.description} Lookback: ${lookback(name)}.` };
  return null;
}

/** The formula around the character an error points at; `position` counts code points, as Python does. */
export function pointAt(text: string, position: number | null): { before: string; at: string; after: string } | null {
  if (position === null || !Number.isInteger(position) || position < 0) return null;
  const chars = [...text];
  return { before: chars.slice(0, position).join(""), at: chars[position] ?? "", after: chars.slice(position + 1).join("") };
}

/** The guide entry for a name the language knows; the reference's top for anything else. */
export function guideHref(name: string | null): string {
  return name !== null && names().includes(name) ? `/guide#${anchor(name)}` : "/guide#reference";
}
