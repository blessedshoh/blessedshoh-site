// The part of D1's API the hub uses (prepare / bind / all / first / run / batch), over Node's
// built-in SQLite, so HQ's database code runs unchanged against the real migrations.
// Shared by the hub's tests and the HQ connector's tests.
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { HISTORY_TABLES } from "../src/lib/hq-history.ts";

const MIGRATIONS = new URL("../migrations/", import.meta.url);

export function d1(raw) {
  const returnsRows = (sql) => /^\s*(SELECT|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const statement = (sql, args = []) => ({
    sql,
    args,
    bind: (...values) => statement(sql, values),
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

/** Every recorded HQ table's rows, to compare before and after. A page's version only ever goes up, so it is left out. */
export function dumpHq(raw) {
  return Object.fromEntries(
    Object.entries(HISTORY_TABLES).map(([table, { key }]) => [
      table,
      raw.prepare(`SELECT * FROM ${table} ORDER BY ${key.join(", ")}`).all().map(({ version, ...row }) => row),
    ]),
  );
}
