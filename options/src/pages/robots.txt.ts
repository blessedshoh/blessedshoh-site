import type { APIRoute } from "astro";
import { robotsTxt } from "@blessedshoh/kit/seo";

export const prerender = true;

// The visit counter and the stored price grids are data for the page, not pages.
export const GET: APIRoute = ({ site }) =>
  new Response(robotsTxt(String(site), ["/hit", "/default-grid.json", "/builtin-grid.json"]), {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
