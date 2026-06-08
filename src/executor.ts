import pg from "pg";
import Cursor from "pg-cursor";
import type { ResolvedConnection } from "./config.js";

export type ExecutorErrorCode =
  | "row_limit_exceeded"
  | "query_timeout"
  | "postgres_error";

export class ExecutorError extends Error {
  constructor(
    public code: ExecutorErrorCode,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface ReadResult {
  kind: "read";
  rows: Record<string, unknown>[];
  rowCount: number;
  columns: string[];
  executionTimeMs: number;
}

export interface WriteResult {
  kind: "write";
  rowsAffected: number | null;
  rows: Record<string, unknown>[];
  columns: string[];
  command: string;
  executionTimeMs: number;
}

interface RunOptions {
  pool: pg.Pool;
  conn: ResolvedConnection;
  sql: string;
  mode: "read" | "write";
}

export async function runQuery(opts: RunOptions): Promise<ReadResult | WriteResult> {
  const { pool, conn, sql, mode } = opts;
  const stmtTimeoutMs = conn.timeoutSeconds * 1000;
  const clientTimeoutMs = stmtTimeoutMs + 2000;

  const client = await pool.connect();
  let backendPid: number | null = null;
  let timedOut = false;
  const start = Date.now();

  const clientTimer = setTimeout(() => {
    timedOut = true;
    if (backendPid !== null) {
      // Use a separate short-lived connection so the cancel can land while
      // the query holds the client we already checked out.
      pool
        .query("SELECT pg_cancel_backend($1)", [backendPid])
        .catch(() => {
          /* best-effort cancel */
        });
    }
  }, clientTimeoutMs);

  try {
    const beginSql =
      conn.access === "read_only" || mode === "read"
        ? "BEGIN READ ONLY"
        : "BEGIN";
    await client.query(beginSql);
    await client.query(`SET LOCAL statement_timeout = ${stmtTimeoutMs}`);

    if (conn.defaultSchema) {
      // Names are validated as plain identifiers at config-load time; quote
      // each so reserved words / case are preserved.
      const searchPath = conn.defaultSchema
        .split(",")
        .map((n) => `"${n.trim()}"`)
        .join(", ");
      await client.query(`SET LOCAL search_path TO ${searchPath}`);
    }

    const pidRes = await client.query<{ pid: number }>(
      "SELECT pg_backend_pid() AS pid",
    );
    backendPid = pidRes.rows[0]?.pid ?? null;

    if (mode === "read") {
      const cursor = client.query(new Cursor(sql));
      const rows = await new Promise<Record<string, unknown>[]>(
        (resolve, reject) => {
          cursor.read(conn.maxRows + 1, (err, rs) => {
            if (err) reject(err);
            else resolve(rs as Record<string, unknown>[]);
          });
        },
      );
      // Cursor exposes its row description after first read.
      const fields = (cursor as unknown as { _result?: { fields?: { name: string }[] } })
        ._result?.fields ?? [];
      const columns = fields.map((f) => f.name);
      await new Promise<void>((resolve) => cursor.close(() => resolve()));

      if (rows.length > conn.maxRows) {
        await client.query("ROLLBACK").catch(() => {});
        throw new ExecutorError(
          "row_limit_exceeded",
          `Query returned more than max_rows (=${conn.maxRows}) for connection \"${conn.name}\". Add a LIMIT clause or refine your WHERE.`,
          { max_rows: conn.maxRows, connection: conn.name },
        );
      }

      await client.query("COMMIT");
      return {
        kind: "read",
        rows,
        rowCount: rows.length,
        columns,
        executionTimeMs: Date.now() - start,
      };
    }

    const res = await client.query(sql);
    if (Array.isArray(res)) {
      // Multi-statement command; reject — we want a single statement per call.
      await client.query("ROLLBACK").catch(() => {});
      throw new ExecutorError(
        "postgres_error",
        "Multiple statements in a single call are not supported. Send one statement at a time.",
      );
    }
    if (res.rows.length > conn.maxRows) {
      await client.query("ROLLBACK").catch(() => {});
      throw new ExecutorError(
        "row_limit_exceeded",
        `RETURNING clause produced more than max_rows (=${conn.maxRows}) for connection \"${conn.name}\".`,
        { max_rows: conn.maxRows, connection: conn.name },
      );
    }
    await client.query("COMMIT");
    return {
      kind: "write",
      rowsAffected: typeof res.rowCount === "number" ? res.rowCount : null,
      rows: res.rows as Record<string, unknown>[],
      columns: (res.fields ?? []).map((f) => f.name),
      command: res.command,
      executionTimeMs: Date.now() - start,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err instanceof ExecutorError) throw err;

    const pgErr = err as NodeJS.ErrnoException & { code?: string; message: string };
    if (timedOut || pgErr.code === "57014") {
      throw new ExecutorError(
        "query_timeout",
        `Query exceeded timeout of ${conn.timeoutSeconds}s on connection \"${conn.name}\".`,
        { timeout_seconds: conn.timeoutSeconds, connection: conn.name },
      );
    }
    throw new ExecutorError("postgres_error", pgErr.message, {
      code: pgErr.code,
    });
  } finally {
    clearTimeout(clientTimer);
    client.release();
  }
}
