import type { APIRoute } from "astro";
import { robotsTxt } from "@blessedshoh/kit/seo";

export const prerender = true;

// The visit counter and the stored curve data are for the page, not pages.
export const GET: APIRoute = ({ site }) =>
  new Response(robotsTxt(String(site), ["/hit", "/curve.json", "/history.json"]), {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
