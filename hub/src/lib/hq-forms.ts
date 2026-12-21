// The forms on HQ's front page, Recent and the area pages. Each function handles the actions
// it knows and returns false for the rest; the page redirects, or shows an Invalid's message.

import { addArea, addJournal, deleteJournal, listAreas, listJournal, setArea, type AreaPatch, type Mood } from "./hq-areas.ts";
import { markSeen, undoChange } from "./hq-history.ts";
import { todayIn } from "./hq.ts";
import { Invalid } from "./validate.ts";

const field = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const whole = (form: FormData, key: string): number => {
  const n = Number(field(form, key) || "x");
  if (!Number.isInteger(n) || n <= 0) throw new Invalid("That entry could not be found.");
  return n;
};

/** Undo one change, or mark every change that was on the page as seen. */
export async function reviewAction(db: D1Database, who: string, form: FormData): Promise<boolean> {
  const action = field(form, "action");
  if (action === "undo") await undoChange(db, who, field(form, "batch"));
  else if (action === "seen") await markSeen(db, whole(form, "upto"));
  else return false;
  return true;
}

/** Add, rename, archive or bring back an area. */
export async function areasAction(db: D1Database, who: string, form: FormData): Promise<boolean> {
  const id = field(form, "id");
  switch (field(form, "action")) {
    case "area-add":
      await addArea(db, who, field(form, "name"));
      return true;
    case "area-rename":
      await setArea(db, who, id, { name: field(form, "name") });
      return true;
    case "area-archive":
      await setArea(db, who, id, { archived: true });
      return true;
    case "area-restore":
      await setArea(db, who, id, { archived: false });
      return true;
    default:
      return false;
  }
}

/** An area page's own forms: goal and status, and the journal. */
export async function areaAction(db: D1Database, who: string, id: string, form: FormData): Promise<boolean> {
  switch (field(form, "action")) {
    case "area": {
      const now = (await listAreas(db, true)).find((a) => a.id === id);
      if (!now) throw new Invalid(`There is no area "${id}" in HQ.`);
      // Only what changed: sending an unchanged status again would give it today's date.
      const patch: AreaPatch = {};
      if (field(form, "goal") !== now.goal) patch.goal = field(form, "goal");
      if (field(form, "status_line") !== now.status_line) patch.status_line = field(form, "status_line");
      if (field(form, "mood") !== now.mood) patch.mood = field(form, "mood") as Mood; // checked by setArea
      if (Object.keys(patch).length > 0) await setArea(db, who, id, patch);
      return true;
    }
    case "journal":
      await addJournal(db, who, { area: id, text: field(form, "text"), day: field(form, "day") || todayIn(), milestone: form.has("milestone") });
      return true;
    case "journal-delete": {
      const entry = whole(form, "id");
      if ((await listJournal(db, { area: id, limit: 1000 })).some((j) => j.id === entry)) await deleteJournal(db, who, entry);
      return true;
    }
    default:
      return false;
  }
}
