import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { sendFile } from "../../../../lib/hq-files-http.ts";

/** One version's file. `?download` saves it instead of opening it. */
export const GET: APIRoute = ({ params, url }) => sendFile(env.DB, env.FILES, params.id, url.searchParams.has("download"));
