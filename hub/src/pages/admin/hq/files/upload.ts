import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { uploadFile } from "../../../../lib/hq-files-http.ts";

export const PUT: APIRoute = ({ request }) => uploadFile(env.DB, env.FILES, request);
