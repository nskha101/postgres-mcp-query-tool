import { readFileSync } from "node:fs";
import { z } from "zod";

const ConnectionSchema = z
  .object({
    url: z.string().min(1).optional(),
    url_env: z.string().min(1).optional(),
    access: z.enum(["read_only", "read_write"]),
    max_rows: z.number().int().positive().default(1000),
    timeout_seconds: z.number().int().positive().default(30),
    // Optional schema (or comma-separated list of schemas) to set as the
    // search_path for every query on this connection, so unqualified table
    // names resolve without a schema prefix. Each name must be a plain SQL
    // identifier.
    default_schema: z
      .string()
      .min(1)
      .refine(
        (s) =>
          s
            .split(",")
            .every((n) => /^[A-Za-z_][A-Za-z0-9_$]*$/.test(n.trim())),
        {
          message:
            "default_schema must be a schema name or comma-separated list of plain identifiers.",
        },
      )
      .optional(),
  })
  .refine((c) => Boolean(c.url) !== Boolean(c.url_env), {
    message: "Each connection must set exactly one of `url` or `url_env`.",
  });

const ConfigSchema = z.object({
  connections: z.record(z.string().min(1), ConnectionSchema).refine(
    (r) => Object.keys(r).length > 0,
    { message: "At least one connection must be configured." },
  ),
});

export type Access = "read_only" | "read_write";

export interface ResolvedConnection {
  name: string;
  url: string;
  access: Access;
  maxRows: number;
  timeoutSeconds: number;
  defaultSchema?: string;
}

export interface ResolvedConfig {
  connections: Map<string, ResolvedConnection>;
}

/** Read and resolve config from a JSON file on disk. */
export function loadConfig(path: string): ResolvedConfig {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(
      `Failed to read config at ${path}: ${(err as Error).message}`,
    );
  }
  return parseConfig(raw, `config at ${path}`);
}

/**
 * Resolve config from a raw JSON string. Used when the config is supplied
 * inline (e.g. via the POSTGRES_MCP_CONFIG env var or --config-json) instead
 * of pointing at a file on disk.
 */
export function parseConfig(raw: string, source = "inline config"): ResolvedConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${source} is not valid JSON: ${(err as Error).message}`);
  }

  const result = ConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Invalid config: ${result.error.message}`);
  }

  const connections = new Map<string, ResolvedConnection>();
  for (const [name, conn] of Object.entries(result.data.connections)) {
    let url: string;
    if (conn.url) {
      url = conn.url;
    } else {
      const envVal = process.env[conn.url_env!];
      if (!envVal || envVal.length === 0) {
        throw new Error(
          `Connection \"${name}\" requires env var ${conn.url_env}, but it is unset or empty.`,
        );
      }
      url = envVal;
    }

    connections.set(name, {
      name,
      url,
      access: conn.access,
      maxRows: conn.max_rows,
      timeoutSeconds: conn.timeout_seconds,
      defaultSchema: conn.default_schema,
    });
  }

  return { connections };
}
