import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Pools } from "../pool.js";
import { validateWriteQuery } from "../validator.js";
import { ExecutorError, runQuery } from "../executor.js";

export function registerExecuteWriteQuery(server: McpServer, pools: Pools) {
  server.registerTool(
    "execute_write_query",
    {
      title: "Execute a Postgres write query (INSERT/UPDATE/DELETE/DDL)",
      description:
        "Run a write query against a connection whose access is read_write. Refused on read_only connections. DELETE/UPDATE without WHERE, with always-true WHERE, or TRUNCATE are blocked. DDL (CREATE/DROP/ALTER/RENAME/GRANT/REVOKE) and DELETE require confirm_destructive: true after the user explicitly approves the exact query.",
      inputSchema: {
        connection: z.string().min(1).describe("Name of the configured connection."),
        query: z.string().min(1).describe("The SQL statement to execute."),
        confirm_destructive: z
          .boolean()
          .optional()
          .describe(
            "Set to true ONLY after the user has explicitly approved a DDL or DELETE statement.",
          ),
      },
    },
    async ({ connection, query, confirm_destructive }): Promise<CallToolResult> => {
      let pool, conn;
      try {
        ({ pool, conn } = pools.get(connection));
      } catch (err) {
        return errorResult("unknown_connection", (err as Error).message);
      }

      if (conn.access === "read_only") {
        return errorResult(
          "read_only_connection",
          `Connection \"${conn.name}\" is read_only and cannot accept writes. Use list_connections to find a read_write connection.`,
          { connection: conn.name },
        );
      }

      const v = validateWriteQuery(query, confirm_destructive ?? false);
      if (!v.allowed) {
        return errorResult(
          v.requiresConfirmation ? "needs_confirmation" : "validation_failed",
          v.reason ?? "Query rejected.",
        );
      }

      try {
        const res = await runQuery({ pool, conn, sql: query, mode: "write" });
        const payload = res.kind === "write"
          ? {
              command: res.command,
              rows_affected: res.rowsAffected,
              rows: res.rows,
              columns: res.columns,
              execution_time_ms: res.executionTimeMs,
            }
          : { rows: res.rows, columns: res.columns, execution_time_ms: res.executionTimeMs };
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
