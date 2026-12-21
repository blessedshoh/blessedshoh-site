// The part of D1's API the hub uses (prepare / bind / all / first / run / batch), over Node's
// built-in SQLite, so HQ's database code runs unchanged against the real migrations.
// Shared by the hub's tests and the HQ connector's tests.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { HISTORY_TABLES } from "../src/lib/hq-history.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** D1's own limits, which plain SQLite doesn't have: 100 bound values, and 50 bytes in a LIKE pattern. */
function withinLimits(sql, args) {
  if (args.length > 100) throw new Error(`D1: too many bound values (${args.length})`);
  if (/\bLIKE\s*\?/i.test(sql) && args.some((a) => typeof a === "string" && a.startsWith("%") && Buffer.byteLength(a) > 50)) throw new Error("D1: LIKE pattern too long");
}

export function d1(raw) {
  const returnsRows = (sql) => /^\s*(SELECT|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const statement = (sql, args = []) => ({
    sql,
    args,
    bind: (...values) => {
      withinLimits(sql, values);
      return statement(sql, values);
    },
    all: async () => ({ results: raw.prepare(sql).all(...args) }),
    first: async () => raw.prepare(sql).get(...args) ?? null,
    run: async () => ({ meta: raw.prepare(sql).run(...args) }),
  });
  return {
    prepare: (sql) => statement(sql),
    batch: async (list) => {
      raw.exec("BEGIN");
      try {
        const out = list.map((s) => ({ results: returnsRows(s.sql) ? raw.prepare(s.sql).all(...s.args) : (raw.prepare(s.sql).run(...s.args), []) }));
        raw.exec("COMMIT");
        return out;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

export const migration = (name) => readFileSync(new URL(name, MIGRATIONS), "utf8");

/** An in-memory database with every migration applied in order (or only `names`). */
export function freshDb(names = readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort()) {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  for (const name of names) raw.exec(migration(name));
  return { raw, db: d1(raw) };
}

/** An in-memory stand-in for the R2 bucket, checking the checksum as R2 does. `objects` maps a key to { bytes, options }. */
export function fakeBucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, body, options = {}) {
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      if (options.sha256) {
        const sum = createHash("sha256").update(bytes).digest("hex");
        if (sum !== options.sha256) throw new Error("put: The SHA-256 checksum you specified did not match what we received. (10037)");
      }
      objects.set(key, { bytes, options });
      return { key, size: bytes.length };
    },
    async get(key) {
      const found = objects.get(key);
      return found ? { key, size: found.bytes.length, body: new Response(found.bytes).body } : null;
    },
    async delete(keys) {
      for (const key of [keys].flat()) objects.delete(key);
    },
  };
}

/** Every recorded HQ table's rows, to compare before and after. A page's version only ever goes up, so it is left out. */
export function dumpHq(raw) {
  return Object.fromEntries(
    Object.entries(HISTORY_TABLES).map(([table, { key }]) => [
      table,
      raw.prepare(`SELECT * FROM ${table} ORDER BY ${key.join(", ")}`).all().map(({ version, ...row }) => row),
    ]),
  );
}
