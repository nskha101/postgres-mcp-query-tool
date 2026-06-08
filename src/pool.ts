import pg from "pg";
import type { ResolvedConfig, ResolvedConnection } from "./config.js";

export class Pools {
  private pools = new Map<string, pg.Pool>();
  private connections: Map<string, ResolvedConnection>;

  constructor(config: ResolvedConfig) {
    this.connections = config.connections;
    for (const conn of config.connections.values()) {
      this.pools.set(
        conn.name,
        new pg.Pool({
          connectionString: conn.url,
          max: 5,
          application_name: "postgres-mcp-query-tool",
        }),
      );
    }
  }

  get(name: string): { pool: pg.Pool; conn: ResolvedConnection } {
    const pool = this.pools.get(name);
    const conn = this.connections.get(name);
    if (!pool || !conn) {
      throw new Error(
        `Unknown connection \"${name}\". Configured connections: ${[...this.connections.keys()].join(", ")}`,
      );
    }
    return { pool, conn };
  }

  list(): ResolvedConnection[] {
    return [...this.connections.values()];
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.pools.values()].map((p) => p.end()));
  }
}
