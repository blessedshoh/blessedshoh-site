import type { APIRoute } from "astro";
import { robotsTxt } from "@blessedshoh/kit/seo";

export const prerender = true;

// The dashboard sits behind Cloudflare Access, and /api serves the project list as data.
export const GET: APIRoute = ({ site }) =>
  new Response(robotsTxt(String(site), ["/admin", "/api/"]), { headers: { "content-type": "text/plain; charset=utf-8" } });
