import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Pools } from "./pool.js";
import { registerListConnections } from "./tools/list_connections.js";
import { registerExecuteReadQuery } from "./tools/execute_read_query.js";
import { registerExecuteWriteQuery } from "./tools/execute_write_query.js";

export async function startServer(pools: Pools): Promise<{ shutdown: () => Promise<void> }> {
  const server = new McpServer({
    name: "postgres-mcp-query-tool",
    version: "0.1.0",
  });

  registerListConnections(server, pools);
  registerExecuteReadQuery(server, pools);
  registerExecuteWriteQuery(server, pools);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  return {
    shutdown: async () => {
      await server.close().catch(() => {});
      await pools.closeAll().catch(() => {});
    },
  };
}
