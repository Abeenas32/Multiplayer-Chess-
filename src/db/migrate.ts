/**
 * Applies pending migrations, then exits. Production runs this once before the
 * app starts; it needs no dev dependencies, unlike `drizzle-kit migrate`.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const pool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  await migrate(drizzle(pool), { migrationsFolder: "src/db/migrations" });
  console.log("migrations applied");
} finally {
  await pool.end();
}
