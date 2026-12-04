// The change log: every admin write adds one line in the same database batch, so the log can
// never miss an edit. Kept apart from admin.ts so the HQ connector can use it on its own.

export const logStatement = (db: D1Database, who: string, area: string, summary: string) =>
  db.prepare("INSERT INTO changes (who, area, summary) VALUES (?, ?, ?)").bind(who, area, summary.slice(0, 300));
