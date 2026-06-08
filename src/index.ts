#!/usr/bin/env node
import { resolve } from "node:path";
import { loadConfig, parseConfig, type ResolvedConfig } from "./config.js";
import { Pools } from "./pool.js";
import { startServer } from "./server.js";

const HELP = `postgres-mcp-query-tool

A read-only-aware MCP server for querying Postgres databases.

Usage:
  postgres-mcp-query-tool --config <path-to-config.json>
  postgres-mcp-query-tool --config-json '<inline JSON>'

Config source (first match wins):
  1. --config-json '<json>'   inline JSON on the command line
  2. POSTGRES_MCP_CONFIG       env var holding the config JSON
  3. --config <path>           path to a JSON file (default: ./config.json)
`;

interface ConfigSource {
  kind: "inline" | "file";
  value: string;
}

function parseArgs(argv: string[]): { source: ConfigSource } {
  let configPath: string | null = null;
  let inlineJson: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--config" || arg === "-c") {
      const next = argv[i + 1];
      if (!next) throw new Error(`Missing value for ${arg}`);
      configPath = next;
      i++;
    } else if (arg && arg.startsWith("--config=")) {
      configPath = arg.slice("--config=".length);
    } else if (arg === "--config-json") {
      const next = argv[i + 1];
      if (!next) throw new Error(`Missing value for ${arg}`);
      inlineJson = next;
      i++;
    } else if (arg && arg.startsWith("--config-json=")) {
      inlineJson = arg.slice("--config-json=".length);
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(HELP);
      process.exit(0);
    }
  }

  // Precedence: explicit inline flag > env var > file path > default file.
  if (inlineJson !== null) return { source: { kind: "inline", value: inlineJson } };
  const envJson = process.env.POSTGRES_MCP_CONFIG;
  if (envJson && envJson.trim().length > 0) {
    return { source: { kind: "inline", value: envJson } };
  }
  return { source: { kind: "file", value: resolve(configPath ?? "./config.json") } };
}

async function main() {
  const { source } = parseArgs(process.argv.slice(2));

  let config: ResolvedConfig;
  try {
    config =
      source.kind === "inline"
        ? parseConfig(source.value, "POSTGRES_MCP_CONFIG/--config-json")
        : loadConfig(source.value);
  } catch (err) {
    process.stderr.write(`[postgres-mcp-query-tool] ${(err as Error).message}\n`);
    process.exit(1);
  }

  const pools = new Pools(config);
  const { shutdown } = await startServer(pools);

  const stop = async (signal: string) => {
    process.stderr.write(`[postgres-mcp-query-tool] received ${signal}, shutting down\n`);
    await shutdown();
    process.exit(0);
  };
  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("SIGTERM", () => void stop("SIGTERM"));
}

main().catch((err) => {
  process.stderr.write(`[postgres-mcp-query-tool] fatal: ${(err as Error).stack ?? err}\n`);
  process.exit(1);
});
