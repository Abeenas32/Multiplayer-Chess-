import { beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { Pool } from "pg";
import { type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "../../src/db/schema.js";
import { createHttpApp } from "../../src/http/server.js";
import { createDb, getDb as getSrcDb } from "../../src/db/client.js";
import { Redis } from "ioredis";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://chess:chess@localhost:5432/chess_test";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";

let pool: Pool;
let redis: Redis;
let app: ReturnType<typeof createHttpApp>;

export function getTestDb(): NodePgDatabase<typeof schema> {
  return getSrcDb();
}

export function getTestRedis(): Redis {
  return redis;
}

export function getTestApp(): ReturnType<typeof createHttpApp> {
  return app;
}

export async function setupTestDatabase(): Promise<void> {
  pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 5 });

  // Run migrations - create ENUM types (check if they exist first to avoid conflicts)
  const types = [
    { name: "game_end_reason", values: "'checkmate', 'resignation', 'timeout', 'abandonment', 'agreement', 'stalemate', 'insufficient_material', 'threefold_repetition', 'fifty_move'" },
    { name: "game_result_code", values: "'1-0', '0-1', '1/2-1/2'" },
    { name: "game_status", values: "'active', 'finished'" },
    { name: "side", values: "'w', 'b'" },
    { name: "time_control_bucket", values: "'bullet', 'blitz', 'rapid'" },
  ];

  for (const type of types) {
    const exists = await pool.query(
      `SELECT 1 FROM pg_type WHERE typname = $1 AND typnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public')`,
      [type.name]
    );
    if (exists.rows.length === 0) {
      await pool.query(`CREATE TYPE "public"."${type.name}" AS ENUM(${type.values});`);
    }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS "users" (
      "id" text PRIMARY KEY NOT NULL,
      "username" text NOT NULL UNIQUE,
      "password_hash" text,
      "created_at" timestamp with time zone DEFAULT now() NOT NULL
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS "games" (
      "id" text PRIMARY KEY NOT NULL,
      "white_id" text NOT NULL REFERENCES "users"("id"),
      "black_id" text NOT NULL REFERENCES "users"("id"),
      "time_control" jsonb NOT NULL,
      "status" "game_status" DEFAULT 'active' NOT NULL,
      "result" "game_result_code",
      "result_reason" "game_end_reason",
      "pgn" text,
      "final_fen" text,
      "started_at" timestamp with time zone NOT NULL,
      "ended_at" timestamp with time zone
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS "games_white_id_ended_at_idx" ON "games" ("white_id", "ended_at");
    CREATE INDEX IF NOT EXISTS "games_black_id_ended_at_idx" ON "games" ("black_id", "ended_at");
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS "moves" (
      "game_id" text NOT NULL REFERENCES "games"("id") ON DELETE CASCADE,
      "ply" integer NOT NULL,
      "san" text NOT NULL,
      "uci" text NOT NULL,
      "time_spent_ms" integer NOT NULL,
      "created_at" timestamp with time zone DEFAULT now() NOT NULL,
      PRIMARY KEY ("game_id", "ply")
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS "ratings" (
      "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "time_control_bucket" "time_control_bucket" NOT NULL,
      "rating" integer DEFAULT 1500 NOT NULL,
      "deviation" integer DEFAULT 350 NOT NULL,
      "volatility" integer DEFAULT 60 NOT NULL,
      "games_played" integer DEFAULT 0 NOT NULL,
      PRIMARY KEY ("user_id", "time_control_bucket")
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS "ratings_bucket_rating_idx" ON "ratings" ("time_control_bucket", "rating");
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS "rating_history" (
      "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "game_id" text NOT NULL REFERENCES "games"("id") ON DELETE CASCADE,
      "before" jsonb NOT NULL,
      "after" jsonb NOT NULL,
      "created_at" timestamp with time zone DEFAULT now() NOT NULL,
      PRIMARY KEY ("game_id", "user_id")
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS "rating_history_user_id_idx" ON "rating_history" ("user_id");
    ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "rated" boolean DEFAULT true NOT NULL;
    CREATE TABLE IF NOT EXISTS "friendships" (
      "user_a" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "user_b" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
      "requested_by" text NOT NULL,
      "accepted_at" timestamp with time zone,
      "created_at" timestamp with time zone DEFAULT now() NOT NULL,
      PRIMARY KEY ("user_a", "user_b")
    );
  `);
}

export async function teardownTestDatabase(): Promise<void> {
  if (pool) {
    await pool.end();
  }
  if (redis) {
    await redis.quit();
  }
}

export async function clearDatabase(): Promise<void> {
  await pool.query("TRUNCATE rating_history, ratings, moves, games, users RESTART IDENTITY CASCADE");
}

export async function createTestApp(): Promise<ReturnType<typeof createHttpApp>> {
  redis = new Redis(TEST_REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  await redis.connect();

  app = createHttpApp({ redis });
  return app;
}

// Global setup
beforeAll(async () => {
  // Set test environment variables
  process.env.NODE_ENV = "test";
  process.env.HOST = "0.0.0.0";
  process.env.PORT = "3000";
  process.env.LOG_LEVEL = "silent";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.JWT_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDG6u6hlz36nckQ\nyAjj8je8qxdCU3t0qRf7wYgravwX/31mHu4hDMbOJWUyQSsSan7Da3SsygkSb40j\nEMy+lC28ch0QrLxhac2Gi3YoXZkoRld+8uMaaSuKh35d0n3iPoZTHwWk6rzTsuAr\nuI1SiaY0heJMZJplX+NN2oe7MNZ0n5AjqAU2g5sK7en93mCatprMZb5eeKixFAnf\nT5WLzyUXTPciH4Pq0cfvvtiM48I4m4AUb6AoRUzSPeTafUSe3XgM1DPvVXgb1RO4\nlv/MEYMbb67DUSbh25rylkbRijlarLqaQcAq8GQQBWtoEnxa38igUuI0OPegbyNl\n+u/hllDBAgMBAAECggEABa4szVmD0BXUaZHEyzmeBNm/6sl2g5DWmf5fVJoUA91s\nZ8+nTjNOtBFWT/aTc82tvAfkB5EnbCraVW+D4Uda/QAnO1Qrdv6t+1MdNy7hEkjb\n88ic2qK5NxYCckxyAtV1QYdnwltftA3uH+F/y6UZpXNTUIoo7I8t7wm4CYzt+tuM\nqn5TvCjjywbJDXyjuRVw1fAmwV2BBV31Z6T2d5uS4+dtzYQrZ8Ze6s7L+1OiL/2M\ncbPv3tXRQW2JT7lwO7ib2+AiJzbeyLRfFlFjhaCzISFBNQscg/0TFtifIgQuu62L\nwYvq3V5eQfSxUukYRRN6l1andn1YNpfGna6/de/9lwKBgQD8czcHDVbJvDURwLmn\nnzK4u4rz0NB5c5L1HTfOXwgnwZPrClH+l9VdbJ+EklPpCDA16eXrhHx1N1ajixEg\nbzgcDpoCmgzwC8C9x26On1tZAJtVwMr6RSeN6FsJdjmuUCiOdzFt7LBy2Sm+LIwi\nSPyd6XX6Oh21ZsMBwTqmiUP7MwKBgQDJtwIYJwmrXC9ceetypH7Dtx+ARlrHF+Pf\nq4p1xqiw8QCyOvYW3/ozf6xiza3woaXYHk/D/cQKzISHg/vGdswyRlDlTKmVUjIM\nHl6zYMw4fazWioRRzhJbKDpI9wFgc1OfGF7Zn/QTXfyJPjQMfMDyYeIzH2hhN2q3\nxlny8AbkOwKBgFU342x7AUAKS3PZthIyeGHJ1UcmxykobYRWv57nj440F2WxTyp9\nQKZP461R5Ad3Hycj9NxDFexPqOx+JmLniG5YM38LV7C0lvS5XMXCX4i03rrc4OgI\n7ihGNm0EPsZsArTM4Z+01X9/dUrgKNHuB3Ca/ZthgOPac5ulCdJr5cnnAoGAOc1z\nkDA/mRdFix501dlFahgjssJ2aO7zobiqaK2Q0YN+S5SRyGROckt3vqhp27a2q4Ok\nH+msL9wDbkHn+Cs6wH1d2Rdq0RtItChPwt9OJjH9QU1YNYjzwaN5cEc34ceqgsCd\nDYfEjXg1Ua69g4aMU+iwxS2O36zdq+PvCqq1jtkCgYEAqefeAX0Y+eplFjJIzaKF\n62OJOMKy2K0PVxb7AHf3ADf1EqH3KoUg+Ih9N/diQi57t7pR/dwo8FEC6KsX9A1A\nIgcJ9UKXx3A4quJ0xT4djbP6MG1W+W8kEOtT0QSr6c8/aUmy+7WKl5l6+6jE/DeN\nF7rGsnBTvlYcXWurltw0Uxo=\n-----END PRIVATE KEY-----";
  process.env.JWT_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxuruoZc9+p3JEMgI4/I3\nvKsXQlN7dKkX+8GIK2r8F/99Zh7uIQzGziVlMkErEmp+w2t0rMoJEm+NIxDMvpQt\nvHIdEKy8YWnNhot2KF2ZKEZXfvLjGmkriod+XdJ94j6GUx8FpOq807LgK7iNUomm\nNIXiTGSaZV/jTdqHuzDWdJ+QI6gFNoObCu3p/d5gmraazGW+XniosRQJ30+Vi88l\nF0z3Ih+D6tHH777YjOPCOJuAFG+gKEVM0j3k2n1Ent14DNQz71V4G9UTuJb/zBGD\nG2+uw1Em4dua8pZG0Yo5Wqy6mkHAKvBkEAVraBJ8Wt/IoFLiNDj3oG8jZfrv4ZZQ\nwQIDAQAB\n-----END PUBLIC KEY-----";
  process.env.ALLOWED_ORIGINS = "*";

  await setupTestDatabase();
  createDb(TEST_DATABASE_URL); // Initialize drizzle for src/db/client.ts
  await createTestApp();
}, 30000);

afterAll(async () => {
  await teardownTestDatabase();
}, 10000);

beforeEach(async () => {
  await clearDatabase();
});

afterEach(() => {
  vi.clearAllMocks();
});