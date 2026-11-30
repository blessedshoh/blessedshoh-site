import type { APIRoute } from "astro";
import { sitemapXml } from "@blessedshoh/kit/seo";

// Built once as a static file. The tools list their own pages on their own addresses.
export const prerender = true;

export const GET: APIRoute = ({ site }) =>
  new Response(sitemapXml(String(site), ["/"]), { headers: { "content-type": "application/xml; charset=utf-8" } });
