import cloudflare from "@astrojs/cloudflare";
import svelte from "@astrojs/svelte";
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://backtest.blessedshoh.dev",
  // Pages are rendered per visit so they can read the hub's settings: the admin's
  // feature banner and the project list for the header.
  output: "server",
  adapter: cloudflare({
    imageService: "passthrough",
    // In development, share the hub's local database so dashboard edits show here too.
    persistState: { path: "../hub/.wrangler/state" },
  }),
  session: false,
  integrations: [svelte()],
  server: { port: 4324 },
  devToolbar: { enabled: false },
});
