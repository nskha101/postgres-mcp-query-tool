import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Pools } from "../pool.js";

export function registerListConnections(server: McpServer, pools: Pools) {
  server.registerTool(
    "list_connections",
    {
      title: "List configured database connections",
      description:
        "List configured Postgres connections and their access mode, row cap, and timeout. ALWAYS call this first before issuing queries so you know which connections are read-only and won't accept writes. Never reveals connection URLs or credentials.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => {
      const connections = pools.list().map((c) => ({
        name: c.name,
        access: c.access,
        max_rows: c.maxRows,
        timeout_seconds: c.timeoutSeconds,
        ...(c.defaultSchema ? { default_schema: c.defaultSchema } : {}),
      }));
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ connections }, null, 2),
          },
        ],
      };
    },
  );
}
