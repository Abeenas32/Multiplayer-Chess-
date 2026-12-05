import { beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "../../src/db/schema.js";
import { createHttpApp } from "../../src/http/server.js";
import { Redis } from "ioredis";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://chess:chess@localhost:5432/chess_test";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";

let pool: Pool;
let db: NodePgDatabase<typeof schema>;
let redis: Redis;
let app: ReturnType<typeof createHttpApp>;

export function getTestDb(): NodePgDatabase<typeof schema> {
  return db;
}

export function getTestRedis(): Redis {
  return redis;
}

export function getTestApp(): ReturnType<typeof createHttpApp> {
  return app;
}

export async function setupTestDatabase(): Promise<void> {
  pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 5 });
  db = drizzle(pool, { schema });

  // Run migrations
  await pool.query(`
    CREATE TYPE IF NOT EXISTS "public"."game_end_reason" AS ENUM('checkmate', 'resignation', 'timeout', 'abandonment', 'agreement', 'stalemate', 'insufficient_material', 'threefold_repetition', 'fifty_move');
    CREATE TYPE IF NOT EXISTS "public"."game_result_code" AS ENUM('1-0', '0-1', '1/2-1/2');
    CREATE TYPE IF NOT EXISTS "public"."game_status" AS ENUM('active', 'finished');
    CREATE TYPE IF NOT EXISTS "public"."side" AS ENUM('w', 'b');
    CREATE TYPE IF NOT EXISTS "public"."time_control_bucket" AS ENUM('bullet', 'blitz', 'rapid');
  `);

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
  await setupTestDatabase();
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