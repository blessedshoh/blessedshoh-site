// Import planning-chat exports and HQ update blocks into HQ, from the hub folder:
//
//   node scripts/hq-import.mjs <file> [<file> ...]            local database (default)
//   node scripts/hq-import.mjs --remote <file> [<file> ...]   the live database
//
// Options:
//   --overwrite   also replace items edited in the dashboard since their last import
//   --dry-run     check the files and print what would be imported; write nothing
//
// An export is a .json file or a Markdown file with a ```json block; both carry
// {"source": "masters" | "career", "items": [...]}. Items are matched on (source, id),
// so importing a newer export updates records instead of duplicating them.
//
// A file holding an HQ update block ({"hq_update": 1, ...}, as Claude writes at the end of a
// reply) is checked against the database and applied after any exports, the same way as the
// import page: only the fields it names change, and nothing is deleted.
//
// PRIVACY: the exports hold personal data and this repository is public. They are read
// from wherever you keep them, the generated SQL goes to the system temp folder and is
// deleted after the run, and nothing is written inside the repository.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { TYPES, importSql, parseExport, sqlString } from "../src/lib/hq.ts";
import { applyUpdate, isUpdate, parseUpdate, previewUpdate, updateSummary } from "../src/lib/hq-update.ts";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const files = args.filter((a) => !a.startsWith("--"));
const known = new Set(["--remote", "--local", "--overwrite", "--dry-run"]);
for (const f of flags) if (!known.has(f)) fail(`unknown option ${f}`);
if (files.length === 0) fail("name at least one export or update file");
if (flags.has("--remote") && flags.has("--local")) fail("choose --local or --remote, not both");

const hub = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = flags.has("--remote") ? "--remote" : "--local";
const where = target === "--remote" ? "LIVE" : "local";
const now = new Date().toISOString().replace("T", " ").slice(0, 19); // the format of datetime('now')

const exports = [];
const updates = [];
for (const file of files) {
  try {
    const contents = readFileSync(file, "utf8");
    if (isUpdate(contents)) updates.push({ file, u: parseUpdate(contents) });
    else exports.push({ file, exp: parseExport(contents) });
  } catch (error) {
    fail(`${file}: ${error.message}`);
  }
}
const sources = exports.map((e) => e.exp.source);
if (new Set(sources).size !== sources.length) fail(`two files carry the same source (${sources.join(", ")}); import one per source`);

for (const { file, exp } of exports) {
  const byType = TYPES.map((t) => [t, exp.items.filter((i) => i.type === t).length]).filter(([, n]) => n > 0);
  const dated = exp.items.filter((i) => i.deadline || i.event || i.submitted || i.decision).length;
  const links = exp.items.reduce((n, i) => n + i.related_ids.length, 0);
  console.log(`${exp.source}: ${exp.items.length} items from ${basename(file)} (generated ${exp.generated_at || "?"})`);
  console.log(`  ${byType.map(([t, n]) => `${t} ${n}`).join(", ")}`);
  console.log(`  ${dated} dated, ${exp.items.filter((i) => i.unconfirmed).length} unconfirmed, ${links} related links`);
}

// Updates are checked against the database as it is now (before this run's exports).
const db = wranglerDb();
for (const { file, u } of updates) {
  const p = await previewUpdate(db, u);
  console.log(`update (${u.source}) from ${basename(file)}: ${updateSummary(p)}`);
  for (const a of p.added) console.log(`  new ${a}`);
  for (const c of p.changed) console.log(`  change ${c}`);
  if (p.problems.length > 0 && exports.length === 0) fail(`${file}: ${p.problems.length} problem(s), nothing written:\n- ${p.problems.join("\n- ")}`);
  if (p.problems.length > 0) console.log(`  (${p.problems.length} problem(s) for now; checked again after the exports)`);
}

if (flags.has("--dry-run")) {
  console.log("\nDry run: nothing written.");
  process.exit(0);
}

if (exports.length > 0) importExports();
for (const { file, u } of updates) {
  console.log(`\nApplying ${basename(file)} to the ${where} database...`);
  try {
    console.log(`  done: ${updateSummary(await applyUpdate(db, "import script", u))}`);
  } catch (error) {
    fail(`${file}: ${error.message}`);
  }
}

function importExports() {
  const sql = exports.map(({ exp }) => importSql(exp, { overwrite: flags.has("--overwrite"), now })).join("");
  const tmp = join(tmpdir(), `hq-import-${process.pid}-${Date.now()}.sql`);
  writeFileSync(tmp, sql, { encoding: "utf8", mode: 0o600 });
  try {
    console.log(`\nWriting to the ${where} database...`);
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
}

/**
 * Enough of D1's API for lib/hq-update.ts, run through wrangler: each query is one
 * `d1 execute --command` with its values written in as SQL literals, and a batch is one
 * `--file` run from the system temp folder, deleted afterwards.
 */
function wranglerDb() {
  const literal = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : sqlString(String(v)));
  const inline = (sql, values) => {
    let i = 0;
    return sql.replace(/\?/g, () => literal(values[i++])); // HQ's SQL has no literal question marks
  };
  const query = (sql) => JSON.parse(wrangler(["d1", "execute", "blessedshoh-hub", target, "--json", "--command", sql], true))[0]?.results ?? [];
  const statement = (sql, values = []) => ({
    sql: inline(sql, values),
    bind: (...next) => statement(sql, next),
    all: async () => ({ results: query(inline(sql, values)) }),
    first: async () => query(inline(sql, values))[0] ?? null,
    run: async () => (query(inline(sql, values)), { meta: {} }),
  });
  return {
    prepare: (sql) => statement(sql),
    batch: async (list) => {
      const tmp = join(tmpdir(), `hq-update-${process.pid}-${Date.now()}.sql`);
      writeFileSync(tmp, list.map((s) => `${s.sql.trim().replace(/;$/, "")};`).join("\n"), { encoding: "utf8", mode: 0o600 });
      try {
        wrangler(["d1", "execute", "blessedshoh-hub", target, "--file", tmp, "--json"], true);
      } finally {
        rmSync(tmp, { force: true });
      }
      return list.map(() => ({ results: [] }));
    },
  };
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
