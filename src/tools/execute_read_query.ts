import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Pools } from "../pool.js";
import { validateReadQuery } from "../validator.js";
import { ExecutorError, runQuery } from "../executor.js";

export function registerExecuteReadQuery(server: McpServer, pools: Pools) {
  server.registerTool(
    "execute_read_query",
    {
      title: "Execute a read-only Postgres query",
      description:
        "Run a read-only query (SELECT, WITH, SHOW, EXPLAIN, VALUES, TABLE) against a configured Postgres connection. Runs inside a READ ONLY transaction, so writes are rejected by the database itself. Returns rows up to the connection's max_rows; if more rows would be returned, the call fails with row_limit_exceeded so add a LIMIT clause.",
      inputSchema: {
        connection: z
          .string()
          .min(1)
          .describe(
            "Name of the configured connection (see list_connections).",
          ),
        query: z.string().min(1).describe("The SQL query to execute."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ connection, query }): Promise<CallToolResult> => {
      let pool, conn;
      try {
        ({ pool, conn } = pools.get(connection));
      } catch (err) {
        return errorResult("unknown_connection", (err as Error).message);
      }

      const v = validateReadQuery(query);
      if (!v.allowed) {
        return errorResult("validation_failed", v.reason ?? "Query rejected.");
      }

      try {
        const res = await runQuery({ pool, conn, sql: query, mode: "read" });
        const payload = {
          rows: res.rows,
          row_count: res.kind === "read" ? res.rowCount : 0,
          columns: res.columns,
          execution_time_ms: res.executionTimeMs,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        };
      } catch (err) {
        if (err instanceof ExecutorError) {
          return errorResult(err.code, err.message, err.details);
        }
        return errorResult("postgres_error", (err as Error).message);
      }
    },
  );
}

function errorResult(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: code, message, details: details ?? {} }, null, 2),
      },
    ],
  };
}
