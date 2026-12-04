// The hub's Worker entry: Astro answers every request, and a daily cron trigger sends HQ's
// morning email (00:00 UTC = 08:00 in Shanghai). See lib/hq-digest.ts for what it says.
import { handle } from "@astrojs/cloudflare/handler";
import { sendDigest } from "./lib/hq-digest.ts";
import { todayIn } from "./lib/hq.ts";

export default {
  fetch: handle,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      sendDigest(env, todayIn(), { manual: false }).then(
        (result) => console.log(`HQ daily email: ${result}`),
        (error) => {
          // Logged so the failure shows in the Worker's observability; the next day tries again.
          console.error("HQ daily email failed", error);
          throw error;
        },
      ),
    );
  },
} satisfies ExportedHandler<Env>;
