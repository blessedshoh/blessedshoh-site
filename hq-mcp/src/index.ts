// The HQ connector: a remote MCP server for claude.ai at https://hq-mcp.blessedshoh.dev/mcp.
// It reads and writes the hub's D1 database (HQ's tables) through the hub's own HQ code.
//
// OAuthProvider makes this Worker its own OAuth server: Claude registers itself, the owner
// signs in through Cloudflare Access (src/access.ts), and only then does /mcp accept the token.

import { OAuthProvider } from "@cloudflare/workers-oauth-provider";

import { accessHandler, type AccessEnv } from "./access.ts";
import { handleMcp } from "./mcp.ts";

export interface Env extends AccessEnv {
  DB: D1Database;
  FILES: R2Bucket;
  OAUTH_KV: KVNamespace;
}

const ORIGIN = "https://hq-mcp.blessedshoh.dev";

export default new OAuthProvider<Env>({
  apiRoute: "/mcp",
  apiHandler: { fetch: (request: Request, env: Env) => handleMcp(request, env) },
  defaultHandler: accessHandler as unknown as ExportedHandler<Env>,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: ["hq"],
  resourceMetadata: { resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] },
  // A grant lasts while Claude keeps using it, and lapses after 30 idle days.
  refreshTokenIdleTTL: 30 * 24 * 3600,
});
