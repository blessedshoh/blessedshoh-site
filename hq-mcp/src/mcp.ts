// The MCP endpoint itself: a fresh, stateless MCP server per request (Streamable HTTP with
// JSON responses), carrying the HQ tools. index.ts puts it behind OAuth.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { Invalid, toolDefs } from "./tools.ts";

const INSTRUCTIONS =
  "HQ is the owner's private planner for master's applications and the career search. Use hq_today or hq_search first, " +
  "then hq_get for details. Change things with the write tools (or hq_apply_update for several at once) whenever the " +
  "conversation settles something: a submission, a new deadline, a message sent or received, a referee agreeing, a " +
  "document ready. Never invent dates. Tell the owner in one line what you changed. Nothing can be deleted from here.";

export async function handleMcp(request: Request, db: D1Database): Promise<Response> {
  const server = new McpServer({ name: "HQ", version: "1.0.0" }, { instructions: INSTRUCTIONS });
  for (const t of toolDefs(db)) {
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: t.input,
        annotations: { readOnlyHint: !t.write, destructiveHint: false, idempotentHint: !t.write, openWorldHint: false },
      },
      async (args: Record<string, unknown>) => {
        try {
          return { content: [{ type: "text" as const, text: await t.run(args) }] };
        } catch (error) {
          if (error instanceof Invalid) return { content: [{ type: "text" as const, text: `Problem: ${error.message}` }], isError: true };
          throw error;
        }
      },
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}
