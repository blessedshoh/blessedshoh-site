// Writes src/data/language.json: the `language` route's response from a running API.
//
//   pnpm --filter backtest language [apiBase]      (default http://127.0.0.1:8000)
//
// Start the local API first (quant-core: .venv/Scripts/python api/dev.py).
//
// The snapshot is written WITHOUT `lastDay` (controller ruling R12). The top-up moves
// that day every day, so a committed copy would always be stale; the site gets `lastDay`
// from each check and run response instead. The parity check (Part C's smoke step)
// compares this file with the live route after dropping `lastDay` from the live answer
// (see withoutLastDay). The guide, the autocomplete and the hover help read only this file.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** A copy of the language body without `lastDay`. */
export function withoutLastDay(body) {
  const { lastDay: _dropped, ...rest } = body;
  return rest;
}

/** The file's text: the body without `lastDay`, two-space JSON, one trailing newline. */
export function snapshotText(body) {
  return JSON.stringify(withoutLastDay(body), null, 2) + "\n";
}

async function main() {
  const base = (process.argv[2] ?? "http://127.0.0.1:8000").replace(/\/+$/, "");
  const response = await fetch(`${base}/backtest/language`);
  if (!response.ok) throw new Error(`${base}/backtest/language answered ${response.status}`);
  const target = fileURLToPath(new URL("../src/data/language.json", import.meta.url));
  writeFileSync(target, snapshotText(await response.json()));
  console.log(`wrote ${target}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
