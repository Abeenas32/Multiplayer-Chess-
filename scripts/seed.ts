#!/usr/bin/env npx tsx
/**
 * Demo data seeding script.
 * Creates demo users and optionally runs a demo bot that plays random legal moves.
 */
import { createPool, createDb, closePool, getPool } from "../src/db/client.js";
import { Redis } from "ioredis";
import { loadEnv } from "../src/config/env.js";
import { createLogger } from "../src/lib/logger.js";
import { hashPassword, verifyPassword } from "../src/lib/crypto.js";
import { Chess } from "chess.js";
import { WebSocket } from "ws";
import type { Level } from "pino";

const env = loadEnv();
const logger = createLogger({ level: env.LOG_LEVEL === "silent" ? "fatal" : (env.LOG_LEVEL as Level) });

// Demo user configuration
const DEMO_USERS = [
  { username: "demo1", password: "demo1", email: "demo1@example.com" },
  { username: "demo2", password: "demo2", email: "demo2@example.com" },
  { username: "demo3", password: "demo3", email: "demo3@example.com" },
];

const BOT_USER = { username: "chessbot", password: "botpassword123", email: "bot@example.com" };

// Time controls for matchmaking
const TIME_CONTROLS = [
  { name: "bullet", initialMs: 60_000, incrementMs: 0 },
  { name: "blitz", initialMs: 180_000, incrementMs: 2_000 },
  { name: "rapid", initialMs: 600_000, incrementMs: 5_000 },
];

interface DemoUser {
  id: string;
  username: string;
  passwordHash: string;
}

interface UserRow {
  id: string;
  password_hash: string;
}

async function createDemoUsers(_redis: Redis): Promise<DemoUser[]> {
  const pool = getPool();
  const users: DemoUser[] = [];

  for (const user of DEMO_USERS) {
    // Check if user already exists
    const existing = await pool.query<UserRow>("SELECT id, password_hash FROM users WHERE username = $1", [user.username]);

    if (existing.rows.length > 0) {
      const row = existing.rows[0]!; // Non-null assertion: rows.length > 0
      // Verify password matches
      const valid = await verifyPassword(user.password, row.password_hash);
      if (valid) {
        logger.info({ username: user.username }, "Demo user already exists");
        users.push({ id: row.id, username: user.username, passwordHash: row.password_hash });
        continue;
      }
      // Password doesn't match, update it
      const passwordHash = await hashPassword(user.password);
      await pool.query("UPDATE users SET password_hash = $1 WHERE username = $2", [passwordHash, user.username]);
      logger.info({ username: user.username }, "Updated demo user password");
      users.push({ id: row.id, username: user.username, passwordHash });
      continue;
    }

    // Create new user
    const passwordHash = await hashPassword(user.password);
    const id = crypto.randomUUID();
    await pool.query(
      "INSERT INTO users (id, username, password_hash, created_at) VALUES ($1, $2, $3, now())",
      [id, user.username, passwordHash],
    );

    // Initialize ratings for all time controls
    for (const tc of TIME_CONTROLS) {
      await pool.query(
        `INSERT INTO ratings (user_id, time_control_bucket, rating, deviation, volatility, games_played)
         VALUES ($1, $2, 1500, 350, 60, 0)
         ON CONFLICT (user_id, time_control_bucket) DO NOTHING`,
        [id, tc.name],
      );
    }

    logger.info({ username: user.username, id }, "Created demo user");
    users.push({ id, username: user.username, passwordHash });
  }

  return users;
}

async function createBotUser(_redis: Redis): Promise<DemoUser | null> {
  const pool = getPool();

  // Check if bot user already exists
  const existing = await pool.query<UserRow>("SELECT id, password_hash FROM users WHERE username = $1", [BOT_USER.username]);

  if (existing.rows.length > 0) {
    const row = existing.rows[0]!; // Non-null assertion: rows.length > 0
    const valid = await verifyPassword(BOT_USER.password, row.password_hash);
    if (valid) {
      logger.info({ username: BOT_USER.username }, "Bot user already exists");
      return { id: row.id, username: BOT_USER.username, passwordHash: row.password_hash };
    }
    // Password doesn't match, update it
    const passwordHash = await hashPassword(BOT_USER.password);
    await pool.query("UPDATE users SET password_hash = $1 WHERE username = $2", [passwordHash, BOT_USER.username]);
    logger.info({ username: BOT_USER.username }, "Updated bot user password");
    return { id: row.id, username: BOT_USER.username, passwordHash };
  }

  // Create new bot user
  const passwordHash = await hashPassword(BOT_USER.password);
  const id = crypto.randomUUID();
  await pool.query(
    "INSERT INTO users (id, username, password_hash, created_at) VALUES ($1, $2, $3, now())",
    [id, BOT_USER.username, passwordHash],
  );

  // Initialize ratings for all time controls (bot starts at 1200)
  for (const tc of TIME_CONTROLS) {
    await pool.query(
      `INSERT INTO ratings (user_id, time_control_bucket, rating, deviation, volatility, games_played)
       VALUES ($1, $2, 1200, 350, 60, 0)
       ON CONFLICT (user_id, time_control_bucket) DO NOTHING`,
      [id, tc.name],
    );
  }

  logger.info({ username: BOT_USER.username, id }, "Created bot user");
  return { id, username: BOT_USER.username, passwordHash };
}

async function getAuthToken(_redis: Redis, username: string, password: string): Promise<string | null> {
  try {
    const response = await fetch(`http://localhost:${env.PORT}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });

    if (!response.ok) {
      logger.error({ username, status: response.status }, "Login failed");
      return null;
    }

    const data = await response.json() as { accessToken: string };
    return data.accessToken;
  } catch (error) {
    logger.error({ username, err: error }, "Login request failed");
    return null;
  }
}

class DemoBot {
  private ws: WebSocket | null = null;
  private gameId: string | null = null;
  private color: "w" | "b" | null = null;
  private chess: Chess;
  private token: string;
  private username: string;

  constructor(token: string, username: string) {
    this.token = token;
    this.username = username;
    this.chess = new Chess();
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const wsUrl = `ws://localhost:${env.PORT}/ws`;
      this.ws = new WebSocket(wsUrl);

      this.ws.on("open", () => {
        logger.info({ username: this.username }, "Bot WebSocket connected");
        this.send({ type: "auth", token: this.token });
        resolve();
      });

      this.ws.on("message", (data: Buffer) => {
        try {
          const message = JSON.parse(data.toString()) as Record<string, unknown>;
          this.handleMessage(message);
        } catch (error) {
          logger.error({ err: error }, "Failed to parse message");
        }
      });

      this.ws.on("error", (error) => {
        logger.error({ username: this.username, err: error }, "WebSocket error");
        reject(error);
      });

      this.ws.on("close", (code, reason) => {
        logger.info({ username: this.username, code, reason: reason.toString() }, "WebSocket closed");
      });
    });
  }

  private send(message: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private handleMessage(message: unknown): void {
    const msg = message as { type: string; [key: string]: unknown };

    switch (msg.type) {
      case "auth.ok":
        logger.info({ username: this.username, userId: msg.userId }, "Bot authenticated");
        this.joinQueue("blitz"); // Join blitz queue by default
        break;

      case "queue.matched":
        this.gameId = msg.gameId as string;
        this.color = msg.color as "w" | "b";
        this.chess = new Chess();
        logger.info({ username: this.username, gameId: this.gameId, color: this.color }, "Bot matched in game");

        // If we're white, make the first move
        if (this.color === "w") {
          setTimeout(() => this.makeMove(), 500);
        }
        break;

      case "game.state":
        // Full game state on join/reconnect
        if (msg.fen) {
          this.chess.load(msg.fen as string);
        }
        break;

      case "game.move":
        // Opponent made a move
        if (msg.uci) {
          try {
            this.chess.move(msg.uci as string);
          } catch (error) {
            logger.warn({ uci: msg.uci, err: error }, "Failed to apply opponent move");
          }
        }
        // If it's our turn, make a move
        if (this.gameId && this.isOurTurn()) {
          setTimeout(() => this.makeMove(), 500 + Math.random() * 1000);
        }
        break;

      case "game.end":
        logger.info({ username: this.username, gameId: this.gameId, result: msg.result, reason: msg.reason }, "Game ended");
        this.gameId = null;
        this.color = null;
        // Rejoin queue after a delay
        setTimeout(() => this.joinQueue("blitz"), 5000);
        break;

      case "opponent.status":
        logger.info({ username: this.username, status: msg.status }, "Opponent status changed");
        break;

      case "error":
        logger.error({ username: this.username, code: msg.code, message: msg.message }, "Bot received error");
        break;

      case "pong":
        // Heartbeat response
        break;

      default:
        logger.debug({ username: this.username, type: msg.type }, "Unhandled message type");
    }
  }

  private isOurTurn(): boolean {
    if (!this.color) return false;
    return (this.chess.turn() === "w" && this.color === "w") || (this.chess.turn() === "b" && this.color === "b");
  }

  private makeMove(): void {
    if (!this.gameId || !this.isOurTurn()) return;

    const moves = this.chess.moves({ verbose: true }) as Array<{ from: string; to: string; promotion?: string; san: string }>;
    if (moves.length === 0) {
      logger.warn({ username: this.username }, "No legal moves available");
      return;
    }

    // Pick a random legal move (moves.length > 0 guaranteed here)
    const randomIndex = Math.floor(Math.random() * moves.length);
    const move = moves[randomIndex]!; // Non-null assertion: moves.length > 0
    const uci = move.from + move.to + (move.promotion ?? "");

    try {
      this.chess.move(move.san); // Apply locally
      this.send({
        type: "game.move",
        gameId: this.gameId,
        move: move.san,
        ply: this.chess.history().length,
      });
      logger.info({ username: this.username, gameId: this.gameId, move: move.san, uci }, "Bot made move");
    } catch (error) {
      logger.error({ username: this.username, move: move.san, err: error }, "Failed to make move");
    }
  }

  private joinQueue(timeControl: string): void {
    logger.info({ username: this.username, timeControl }, "Bot joining queue");
    this.send({ type: "queue.join", timeControl });
  }

  async start(): Promise<void> {
    await this.connect();

    // Send periodic pings
    const pingInterval = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.send({ type: "ping", ts: Date.now() });
      } else {
        clearInterval(pingInterval);
      }
    }, 15000);
  }

  stop(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.send({ type: "queue.leave" });
      this.ws.close();
    }
  }
}

async function runBot(_botUser: DemoUser): Promise<void> {
  logger.info("Starting demo bot...");

  // Get auth token for bot
  const token = await getAuthToken(new Redis(env.REDIS_URL), BOT_USER.username, BOT_USER.password);
  if (!token) {
    logger.error("Failed to get auth token for bot");
    return;
  }

  const bot = new DemoBot(token, BOT_USER.username);

  // Handle shutdown signals
  const shutdown = () => {
    logger.info("Shutting down bot...");
    bot.stop();
    process.exit(0);
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  await bot.start();

  // Keep running
  await new Promise(() => {}); // Run forever until signal
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const runBotMode = args.includes("--bot");

  logger.info("Starting seed script...");

  // Initialize database
  const pool = createPool(env.DATABASE_URL);
  createDb(env.DATABASE_URL);

  // Test connections
  try {
    await pool.query("SELECT 1");
    logger.info("Database connected");
  } catch (error) {
    logger.error({ err: error }, "Failed to connect to database");
    process.exit(1);
  }

  const redis = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });

  try {
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== "PONG") throw new Error("Redis ping failed");
    logger.info("Redis connected");
  } catch (error) {
    logger.error({ err: error }, "Failed to connect to Redis");
    process.exit(1);
  }

  // Create demo users
  await createDemoUsers(redis);

  // Create bot user
  const botUser = await createBotUser(redis);

  if (runBotMode && botUser != null) {
    // Run the bot (blocks until shutdown)
    await runBot(botUser);
  } else {
    logger.info("Seed completed. Run with --bot to start the demo bot.");
    logger.info("Demo users created:");
    for (const user of DEMO_USERS) {
      logger.info(`  ${user.username} / ${user.password}`);
    }
    logger.info(`Bot user: ${BOT_USER.username} / ${BOT_USER.password}`);
  }

  // Cleanup
  await redis.quit();
  await closePool();
}

main().catch((error) => {
  logger.error({ err: error }, "Seed script failed");
  process.exit(1);
});