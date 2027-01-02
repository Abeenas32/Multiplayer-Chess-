import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema.js";

let pool: Pool | null = null;
let db: NodePgDatabase<typeof schema> | null = null;

export function createPool(databaseUrl: string): Pool {
  if (pool) return pool;
  // Without limits, one stuck query or a dead database leaves requests waiting forever
  pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
    query_timeout: 15_000, // for when the server itself has stopped answering
    keepAlive: true,
  });
  pool.on("error", (error: Error) => {
    console.error("postgres pool error", error);
  });
  return pool;
}

export function getPool(): Pool {
  if (!pool) {
    throw new Error("Pool not initialized. Call createPool() first.");
  }
  return pool;
}

export function createDb(databaseUrl: string): NodePgDatabase<typeof schema> {
  // Reuse the pool created by createPool() instead of opening a second one
  const pgPool = pool ?? createPool(databaseUrl);
  db = drizzle(pgPool, { schema });
  return db;
}

/** The database, or a transaction already open on it. */
export type Transaction = Parameters<Parameters<NodePgDatabase<typeof schema>["transaction"]>[0]>[0];

export function getDb(): NodePgDatabase<typeof schema> {
  if (!db) {
    throw new Error("Database not initialized. Call createDb() first.");
  }
  return db;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    db = null;
  }
}

export { schema };