import type { APIRoute } from "astro";
import { robotsTxt } from "@blessedshoh/kit/seo";

export const prerender = true;

// The visit counter is for the page, not search results.
export const GET: APIRoute = ({ site }) =>
  new Response(robotsTxt(String(site), ["/hit"]), {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
