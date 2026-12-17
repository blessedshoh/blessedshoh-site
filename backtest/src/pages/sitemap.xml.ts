import type { APIRoute } from "astro";
import { sitemapXml } from "@blessedshoh/kit/seo";

export const prerender = true;

export const GET: APIRoute = ({ site }) =>
  new Response(sitemapXml(String(site), ["/", "/guide", "/methodology", "/limits"]), {
    headers: { "content-type": "application/xml; charset=utf-8" },
  });
