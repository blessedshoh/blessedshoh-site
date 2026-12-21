// The hub's Worker entry: Astro answers every request, and a daily cron trigger (00:00 UTC =
// 08:00 in Shanghai) sends HQ's email when there is one to send. See lib/hq-email.ts.
import { handle } from "@astrojs/cloudflare/handler";
import { isSunday, sendHqEmail } from "./lib/hq-email.ts";
import { pruneHistory } from "./lib/hq-history.ts";
import { todayIn } from "./lib/hq.ts";

/** The email, then (on Sundays) clearing old history. Neither stops the other; a failure still fails the run. */
async function daily(env: Env): Promise<void> {
  const today = todayIn();
  const jobs: [string, () => Promise<unknown>][] = [["email", () => sendHqEmail(env, today, { manual: false })]];
  if (isSunday(today)) jobs.push(["history clean-up", () => pruneHistory(env.DB, today)]);
  let failed: unknown = null;
  for (const [name, run] of jobs) {
    try {
      console.log(`HQ ${name}: ${await run()}`);
    } catch (error) {
      // Logged so the failure shows in the Worker's observability; the next run tries again.
      console.error(`HQ ${name} failed`, error);
      failed ??= error;
    }
  }
  if (failed) throw failed;
}

export default {
  fetch: handle,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(daily(env));
  },
} satisfies ExportedHandler<Env>;
