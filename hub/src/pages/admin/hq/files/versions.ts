import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { saveVersion } from "../../../../lib/hq-files-http.ts";

export const POST: APIRoute = ({ request, locals }) => saveVersion(env.DB, locals.admin ?? "", request);
