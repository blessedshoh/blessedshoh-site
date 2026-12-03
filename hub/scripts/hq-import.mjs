// Import planning-chat exports into HQ (the hq_items table), from the hub folder:
//
//   node scripts/hq-import.mjs <export> [<export> ...]            local database (default)
//   node scripts/hq-import.mjs --remote <export> [<export> ...]   the live database
//
// Options:
//   --overwrite   also replace items edited in the dashboard since their last import
//   --dry-run     check the exports and print what would be imported; write nothing
//
// An export is a .json file or a Markdown file with a ```json block; both carry
// {"source": "masters" | "career", "items": [...]}. Items are matched on (source, id),
// so importing a newer export updates records instead of duplicating them.
//
// PRIVACY: the exports hold personal data and this repository is public. They are read
// from wherever you keep them, the generated SQL goes to the system temp folder and is
// deleted after the run, and nothing is written inside the repository.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { TYPES, importSql, parseExport } from "../src/lib/hq.ts";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const files = args.filter((a) => !a.startsWith("--"));
const known = new Set(["--remote", "--local", "--overwrite", "--dry-run"]);
for (const f of flags) if (!known.has(f)) fail(`unknown option ${f}`);
if (files.length === 0) fail("name at least one export file");
if (flags.has("--remote") && flags.has("--local")) fail("choose --local or --remote, not both");

const hub = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = flags.has("--remote") ? "--remote" : "--local";
const now = new Date().toISOString().replace("T", " ").slice(0, 19); // the format of datetime('now')

const exports = files.map((file) => {
  try {
    return { file, exp: parseExport(readFileSync(file, "utf8")) };
  } catch (error) {
    fail(`${file}: ${error.message}`);
  }
});
const sources = exports.map((e) => e.exp.source);
if (new Set(sources).size !== sources.length) fail(`two files carry the same source (${sources.join(", ")}); import one per source`);

for (const { file, exp } of exports) {
  const byType = TYPES.map((t) => [t, exp.items.filter((i) => i.type === t).length]).filter(([, n]) => n > 0);
  const dated = exp.items.filter((i) => i.deadline || i.event || i.submitted || i.decision).length;
  const links = exp.items.reduce((n, i) => n + i.related_ids.length, 0);
  console.log(`${exp.source}: ${exp.items.length} items from ${file.split(/[\\/]/).pop()} (generated ${exp.generated_at || "?"})`);
  console.log(`  ${byType.map(([t, n]) => `${t} ${n}`).join(", ")}`);
  console.log(`  ${dated} dated, ${exp.items.filter((i) => i.unconfirmed).length} unconfirmed, ${links} related links`);
}

if (flags.has("--dry-run")) {
  console.log("\nDry run: nothing written.");
  process.exit(0);
}

const sql = exports.map(({ exp }) => importSql(exp, { overwrite: flags.has("--overwrite"), now })).join("");
const tmp = join(tmpdir(), `hq-import-${process.pid}-${Date.now()}.sql`);
writeFileSync(tmp, sql, { encoding: "utf8", mode: 0o600 });
try {
  console.log(`\nWriting to the ${target === "--remote" ? "LIVE" : "local"} database...`);
  wrangler(["d1", "execute", "blessedshoh-hub", target, "--file", tmp, "--json"], true);
} finally {
  rmSync(tmp, { force: true });
}

const count = wrangler(
  [
    "d1", "execute", "blessedshoh-hub", target, "--json", "--command",
    `SELECT source, COUNT(*) AS n, SUM(imported_at = '${now}') AS written FROM hq_items GROUP BY source ORDER BY source`,
  ],
  true,
);
const rows = JSON.parse(count)[0]?.results ?? [];
console.log("\nIn HQ now:");
for (const r of rows) {
  const skipped = sources.includes(r.source) ? exports.find((e) => e.exp.source === r.source).exp.items.length - r.written : 0;
  console.log(`  ${r.source}: ${r.n} items${sources.includes(r.source) ? ` (${r.written} written now${skipped ? `, ${skipped} kept because you edited them` : ""})` : ""}`);
}

/** Runs the hub's own wrangler with Node directly: no shell, so SQL arguments stay whole. */
function wrangler(wranglerArgs, capture = false) {
  const cli = join(dirname(createRequire(join(hub, "package.json")).resolve("wrangler")), "..", "bin", "wrangler.js");
  const result = spawnSync(process.execPath, [cli, ...wranglerArgs], {
    cwd: hub,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.status !== 0) fail(`wrangler failed (${result.status}): ${(result.stderr || result.stdout || "").slice(-2000)}`);
  return result.stdout;
}

function fail(message) {
  console.error(`hq-import: ${message}`);
  process.exit(1);
}
