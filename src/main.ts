import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import express, { type Express, type Request, type Response } from "express";
import { createServer, type Server as HttpServer } from "http";
import { Redis, type Redis as RedisClient } from "ioredis";
import { loadEnv, type Env } from "./config/env.js";
import { createLogger } from "./lib/logger.js";
import type { Logger, Level } from "pino";
import { createHttpApp } from "./http/server.js";
import { createGateway } from "./ws/gateway.js";
import { ConnectionRegistry } from "./ws/connectionRegistry.js";
import { createGameActor } from "./services/gameActor.js";
import { createGameRegistry } from "./services/gameRegistry.js";
import { createGameService, getGameService } from "./services/gameService.js";
import { ONLINE_REFRESH_MS, OnlineService } from "./services/onlineService.js";
import { createMatchmakingService } from "./services/matchmakingService.js";
import { createTimeoutWorker, getTimeoutWorker } from "./workers/timeoutWorker.js";
import { createMatchmakerWorker, getMatchmakerWorker } from "./workers/matchmakerWorker.js";
import { createPresenceService } from "./services/presenceService.js";
import { createAbandonmentWorker, getAbandonmentWorker } from "./workers/abandonmentWorker.js";
import { createRatingService } from "./services/ratingService.js";
import { createGameOwnership } from "./services/gameOwnership.js";
import { createPubSub } from "./redis/pubsub.js";
import { audit } from "./lib/audit.js";
import { createRateLimiter } from "./lib/rateLimiter.js";
import type { ServerMessage } from "./ws/protocol.js";
import { handleAuth } from "./ws/handlers/auth.js";
import { handleQueueJoin } from "./ws/handlers/queueJoin.js";
import { handleQueueLeave } from "./ws/handlers/queueLeave.js";
import { handleGameJoin } from "./ws/handlers/gameJoin.js";
import { handleGameMove } from "./ws/handlers/gameMove.js";
import { handleGameResign } from "./ws/handlers/gameResign.js";
import { handleGameDrawOffer } from "./ws/handlers/gameDrawOffer.js";
import { handleGameDrawAccept } from "./ws/handlers/gameDrawAccept.js";
import { handleGameDrawDecline } from "./ws/handlers/gameDrawDecline.js";
import { handlePing } from "./ws/handlers/ping.js";
import { createPool, createDb, closePool } from "./db/client.js";

const SHUTDOWN_TIMEOUT_MS = 30_000;
const ORPHAN_SCAN_INTERVAL_MS = 10_000;

export interface AppDeps {
  logger: Logger;
  checkReady: () => Promise<boolean>;
}

export function createApp(deps: AppDeps): Express {
  const app = express();

  app.get("/health", (_request: Request, response: Response): void => {
    void (async () => {
      let ready = false;
      try {
        ready = await deps.checkReady();
      } catch (error) {
        deps.logger.error({ err: error }, "health check failed");
        ready = false;
      }

      if (!ready) {
        response.status(503).send({ status: "unavailable" });
        return;
      }
      response.status(200).send({ status: "ok" });
    })();
  });

  return app;
}

export interface RunningServer {
  app: Express;
  httpServer: HttpServer;
  gateway: ReturnType<typeof createGateway>;
  shutdown: (signal: string) => Promise<void>;
}

export async function startServer(env: Env, logger: Logger): Promise<RunningServer> {
  // One Postgres pool + Drizzle instance for the whole process
  const pool = createPool(env.DATABASE_URL);
  createDb(env.DATABASE_URL);

  const redis: RedisClient = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 5_000,
    // Keep reconnecting after a Redis restart instead of giving up for good
    retryStrategy: (times) => Math.min(times * 200, 2_000),
  });
  redis.on("error", (error: Error) => {
    logger.error({ err: error }, "redis error");
  });

  // Fail fast if DB/Redis are unavailable at boot
  await withTimeout(pool.query("SELECT 1"), 5_000, "Postgres connection timeout").catch((error: unknown) => {
    throw new Error(`Postgres unavailable: ${error instanceof Error ? error.message : String(error)}`);
  });
  logger.info("Postgres connection verified");

  await withTimeout(redis.connect(), 5_000, "Redis connection timeout").catch((error: unknown) => {
    throw new Error(`Redis unavailable: ${error instanceof Error ? error.message : String(error)}`);
  });
  if ((await redis.ping()) !== "PONG") throw new Error("Redis unavailable: ping failed");
  logger.info("Redis connection verified");

  // Must be unique: two instances sharing an id would both think they own a game.
  // The pid isn't, since it is the same in every container.
  const instanceId = env.INSTANCE_ID ?? `standalone-${randomUUID()}`;
  logger.info({ instanceId }, "Starting server instance");

  // Every WebSocket message needs the limiter; without it the first one crashes the process
  createRateLimiter(redis);

  // HTTP app
  const online = new OnlineService(redis, instanceId);
  const app = createHttpApp({ redis, online });
  const httpServer = createServer(app);

  // Services (singletons) - order matters: later ones resolve earlier ones
  const gameRegistry = createGameRegistry({ redis });
  const gameOwnership = createGameOwnership({ redis, instanceId });
  const pubsub = createPubSub({ redis, redisUrl: env.REDIS_URL, instanceId });
  const gameActor = createGameActor({ ownership: gameOwnership, pubsub });
  createRatingService();
  createTimeoutWorker(redis);
  createGameService({ redis });
  createMatchmakingService({ redis });
  createPresenceService(redis);
  const connectionRegistry = new ConnectionRegistry();

  const gateway = createGateway(httpServer, {
    redis,
    connectionRegistry,
    onUserConnected: (userId) => {
      pubsub.publishControl({ type: "user.connected", instanceId, userId }).catch((error: unknown) => {
        logger.warn({ userId, err: error }, "Failed to announce connection");
      });
      online.connected(userId).catch((error: unknown) => {
        logger.warn({ userId, err: error }, "Failed to mark user online");
      });
    },
    isOnline: (userId) => online.isOnline(userId),
    onUserDisconnected: (userId) => {
      online.disconnected(userId).catch((error: unknown) => {
        logger.warn({ userId, err: error }, "Failed to mark user offline");
      });
    },
    handleClientMessage: async (connection, message) => {
      try {
        switch (message.type) {
          case "auth":
            handleAuth(connection, message);
            break;
          case "queue.join":
            await handleQueueJoin(connection, message);
            break;
          case "queue.leave":
            await handleQueueLeave(connection, message);
            break;
          case "game.join":
            await handleGameJoin(connection, message);
            break;
          case "game.move":
            await handleGameMove(connection, message);
            break;
          case "game.resign":
            await handleGameResign(connection, message);
            break;
          case "game.draw.offer":
            await handleGameDrawOffer(connection, message);
            break;
          case "game.draw.accept":
            await handleGameDrawAccept(connection, message);
            break;
          case "game.draw.decline":
            await handleGameDrawDecline(connection, message);
            break;
          case "ping":
            handlePing(connection, message);
            break;
          default: {
            const unknownMsg: never = message;
            const unknownType = (unknownMsg as { type: string }).type;
            logger.warn({ type: unknownType }, "Unknown message type");
            connection.sendError("unknown_message", `Unknown message type: ${unknownType}`);
          }
        }
      } catch (error) {
        logger.error({ type: message.type, err: error }, "Handler error");
        connection.sendError("handler_error", "Failed to process message");
      }
    },
  });

  // Game events from any instance -> local sockets in that game
  pubsub.onGameEvent(async (gameId, event) => {
    const message = event.payload as ServerMessage;
    gateway.broadcastToGame(gameId, message);
    if (message.type === "game.end") {
      // Non-owner instances subscribed on game.join; nothing more will arrive
      await pubsub.unsubscribeFromGameEvents(gameId);
    }
  });

  // Direct messages (e.g. queue.matched) -> the user's socket, if it is on this instance
  pubsub.onUserMessage(({ userId, payload }) => {
    connectionRegistry.get(userId)?.sendServerMessage(payload as ServerMessage);
  });

  const resume = async (gameId: string): Promise<void> => {
    if (await getGameService().saveIfFinished(gameId)) return;
    await pubsub.subscribeToGameEvents(gameId);
    await pubsub.subscribeToCommands(gameId);
    logger.info({ gameId }, "Re-subscribed to pub/sub for recovered game");
  };

  pubsub.onControl(async (msg) => {
    if (msg.instanceId === instanceId) return;
    if (msg.type === "user.connected") {
      if (msg.userId) connectionRegistry.get(msg.userId)?.closeReplaced();
      return;
    }
    if (msg.type === "instance.shutdown" || msg.type === "ownership.recover") {
      logger.info({ from: msg.instanceId, type: msg.type }, "Recovery requested by peer");
      await gameOwnership.recoverOrphaned(resume);
    }
  });
  await pubsub.subscribeToControl();

  // Take over games whose owner died: once at boot, then periodically
  const recovered = await gameOwnership.recoverOrphaned(resume);
  if (recovered.length > 0) {
    logger.info({ recovered, count: recovered.length }, "Recovered orphaned games on startup");
  }
  const recoveryTimer = setInterval(() => {
    void gameOwnership.recoverOrphaned(resume);
  }, ORPHAN_SCAN_INTERVAL_MS);
  recoveryTimer.unref();
  const onlineTimer = setInterval(() => {
    online.refresh(connectionRegistry.getAllUserIds()).catch((error: unknown) => {
      logger.warn({ err: error }, "Failed to refresh online users");
    });
  }, ONLINE_REFRESH_MS);
  onlineTimer.unref();

  // Background workers
  createTimeoutWorker(redis).start();
  createMatchmakerWorker().start();
  createAbandonmentWorker(redis).start();

  audit.startup(instanceId);

  // Start accepting traffic only once everything is wired
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(env.PORT, env.HOST, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (signal: string): Promise<void> => {
    shutdownPromise ??= closeAll(signal);
    return shutdownPromise;
  };

  async function closeAll(signal: string): Promise<void> {
    logger.info({ signal }, "shutdown started");
    const timer = setTimeout(() => {
      logger.error("shutdown timed out");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();

    // 1. Stop accepting new connections; in-flight HTTP requests may finish
    const httpClosed = new Promise<void>((resolve) => httpServer.close(() => resolve()));
    httpServer.closeIdleConnections();

    // 2. Stop background work
    clearInterval(recoveryTimer);
    clearInterval(onlineTimer);
    getTimeoutWorker().stop();
    getMatchmakerWorker().stop();
    getAbandonmentWorker().stop();

    // 3. Close WebSockets. Upgraded sockets keep httpServer.close() pending,
    //    so this must happen before we wait for the HTTP server.
    await gateway.shutdown();
    await httpClosed;

    gameActor.clear();
    gameRegistry.clear();

    // 4. Hand our games over. Release first: peers skip games that still have
    //    an owner, and would then only find them at their next orphan scan.
    const ownedGames = await gameOwnership.getOwnedGames();
    await gameOwnership.shutdown();
    await pubsub.notifyShutdown(ownedGames).catch(() => {});
    await pubsub.shutdown();
    await redis.quit();
    await closePool();
    clearTimeout(timer);
    audit.shutdown(instanceId, signal);
    logger.info("shutdown complete");
  }

  logger.info({ host: env.HOST, port: env.PORT, instanceId }, "listening");
  return { app, httpServer, gateway, shutdown };
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function loadDotEnv(file = ".env"): void {
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

export async function boot(): Promise<void> {
  loadDotEnv();
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL === "silent" ? "fatal" : (env.LOG_LEVEL as Level) });
  logger.info({ nodeEnv: env.NODE_ENV, port: env.PORT }, "Starting server...");
  const server = await startServer(env, logger);

  const onSignal = (signal: NodeJS.Signals): void => {
    void server.shutdown(signal).then(
      () => {
        logger.info("Server shutting down successfully");
        process.exit(0);
      },
      (error: unknown) => {
        logger.error({ err: error }, "shutdown failed");
        process.exit(1);
      },
    );
  };

  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}

if (isDirectRun()) {
  boot().catch((error: unknown) => {
    // Plain stderr: the logger may not be usable if boot failed early
    console.error("boot failed:", error);
    process.exit(1);
  });
}