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
import { createGameService } from "./services/gameService.js";
import { createMatchmakingService } from "./services/matchmakingService.js";
import { createTimeoutWorker } from "./workers/timeoutWorker.js";
import { createMatchmakerWorker } from "./workers/matchmakerWorker.js";
import { createPresenceService } from "./services/presenceService.js";
import { createAbandonmentWorker } from "./workers/abandonmentWorker.js";
import { createGameOwnership } from "./services/gameOwnership.js";
import { createPubSub } from "./redis/pubsub.js";
import { createRateLimiter } from "./lib/rateLimiter.js";
import { metricsMiddleware, metricsHandler } from "./http/plugins/metrics.js";
import { audit } from "./lib/audit.js";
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
const DRAIN_TIMEOUT_MS = 10_000;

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
  // Create and initialize database pool and Drizzle instance
  const pool = createPool(env.DATABASE_URL);
  createDb(env.DATABASE_URL);

  const redis: RedisClient = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 5_000,
    retryStrategy: (times) => {
      if (times > 1) return null; // Stop retrying after 1 attempt
      return 100;
    },
  });
  redis.on("error", (error: Error) => {
    logger.error({ err: error }, "redis error");
  });

  // Test connections with timeout - fail fast if DB/Redis unavailable
  try {
    await Promise.race([
      pool.query("SELECT 1"),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Postgres connection timeout")), 5_000)
      ),
    ]);
    logger.info("Postgres connection verified");
  } catch (error) {
    logger.error({ err: error }, "Failed to connect to Postgres");
    throw new Error(`Postgres unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    await Promise.race([
      redis.connect(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Redis connection timeout")), 5_000)
      ),
    ]);
    const pong = await redis.ping();
    if (pong !== "PONG") {
      throw new Error("Redis ping failed");
    }
    logger.info("Redis connection verified");
  } catch (error) {
    logger.error({ err: error }, "Failed to connect to Redis");
    throw new Error(`Redis unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }

  // Get instance ID for horizontal scaling
  const instanceId = env.INSTANCE_ID ?? `standalone-${process.pid}`;
  logger.info({ instanceId }, "Starting server instance");

  logger.info("Creating HTTP server with auth routes");
  const app = createHttpApp({ redis });
  logger.info("HTTP server created");

  // Initialize rate limiter
  createRateLimiter(redis);
  logger.info("Rate limiter initialized");

  // Add metrics middleware and endpoint
  app.use(metricsMiddleware);
  app.get("/metrics", (req: Request, res: Response) => {
    void metricsHandler(req, res);
  });
  logger.info("Metrics endpoint enabled at /metrics");

  const httpServer = createServer(app);

  await new Promise<void>((resolve, reject) => {
    httpServer.listen(env.PORT, env.HOST, (error?: Error) => {
      if (error) reject(error);
      else resolve();
    });
  });

  // Initialize services (singletons)
  const gameRegistry = createGameRegistry({ redis });
  const gameOwnership = createGameOwnership({ redis, instanceId });
  const pubsub = createPubSub({ redis, redisUrl: env.REDIS_URL, instanceId });
  const gameActor = createGameActor({ ownership: gameOwnership, pubsub });
  createGameService({ redis });
  createMatchmakingService({ redis });
  createPresenceService(redis); // Presence service for reconnection/abandonment
  createTimeoutWorker(redis).start(); // Start timeout worker for server-side clocks
  createMatchmakerWorker().start(); // Start matchmaker worker for pairing
  createAbandonmentWorker(redis).start(); // Start abandonment worker
  const connectionRegistry = new ConnectionRegistry();

  // Subscribe to game events from pub/sub and forward to gateway for WS delivery
  pubsub.onGameEvent(async (_gameId, event) => {
    // event.payload is the full ServerMessage - only game messages have gameId
    const message = event.payload as ServerMessage & { gameId?: string };
    if (message.gameId) {
      gateway.broadcastToGame(message.gameId, message);
    }
    await Promise.resolve();
  });

  // Handle control messages (instance shutdown, recovery)
  pubsub.onControl(async (msg) => {
    if (msg.type === "instance.shutdown") {
      logger.info({ instanceId: msg.instanceId, gameIds: msg.gameIds }, "Instance shutdown notification received");
      // The games owned by the shutting down instance will be recovered via ownership TTL expiry
      // Optionally trigger immediate recovery for those games
      if (msg.gameIds && msg.gameIds.length > 0) {
        for (const _gameId of msg.gameIds) {
          // Re-add to timeout queue if needed
          // Game will be claimed by another instance on next timeout poll
        }
      }
    } else if (msg.type === "ownership.recover") {
      logger.info({ instanceId: msg.instanceId }, "Ownership recovery requested");
      // Trigger recovery scan with re-subscription
      await gameOwnership.recoverOrphaned(async (gameId) => {
        await pubsub.subscribeToGameEvents(gameId);
        await pubsub.subscribeToCommands(gameId);
        logger.info({ gameId }, "Re-subscribed to pub/sub for recovered game");
      });
    }
  });

  // Subscribe to control channel
  await pubsub.subscribeToControl();

  // Recover any orphaned games on startup
  const recovered = await gameOwnership.recoverOrphaned(async (gameId) => {
    await pubsub.subscribeToGameEvents(gameId);
    await pubsub.subscribeToCommands(gameId);
    logger.info({ gameId }, "Re-subscribed to pub/sub for recovered game");
  });
  if (recovered.length > 0) {
    logger.info({ recovered, count: recovered.length }, "Recovered orphaned games on startup");
  }

  // Audit log startup
  audit.startup(instanceId);

  // Create WebSocket gateway with inline message dispatch
  const gateway = createGateway(httpServer, {
    redis,
    connectionRegistry,
    handleClientMessage: async (connection, message) => {
      const clientMsg = message;
      const msgType = clientMsg.type;
      try {
        switch (msgType) {
          case "auth":
            handleAuth(connection, clientMsg);
            break;
          case "queue.join":
            await handleQueueJoin(connection, clientMsg);
            break;
          case "queue.leave":
            await handleQueueLeave(connection, clientMsg);
            break;
          case "game.join":
            await handleGameJoin(connection, clientMsg);
            break;
          case "game.move":
            await handleGameMove(connection, clientMsg);
            break;
          case "game.resign":
            await handleGameResign(connection, clientMsg);
            break;
          case "game.draw.offer":
            await handleGameDrawOffer(connection, clientMsg);
            break;
          case "game.draw.accept":
            await handleGameDrawAccept(connection, clientMsg);
            break;
          case "game.draw.decline":
            await handleGameDrawDecline(connection, clientMsg);
            break;
          case "ping":
            handlePing(connection, clientMsg);
            break;
          default: {
            // Exhaustiveness check - if we reach here, it's an unknown type
            const unknownMsg: never = clientMsg;
            void unknownMsg;
            const unknownType = msgType as string;
            logger.warn({ type: unknownType }, "Unknown message type");
            connection.sendError("unknown_message", `Unknown message type: ${unknownType}`);
            break;
          }
        }
      } catch (error) {
        logger.error({ type: msgType, err: error }, "Handler error");
        connection.sendError("handler_error", "Failed to process message");
      }
    },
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

    // Phase 1: Stop accepting new connections (connection draining)
    logger.info("Stopping HTTP server listener (draining connections)");
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });

    // Phase 2: Wait for in-flight requests to complete (with timeout)
    // Note: httpServer.close() above stops accepting new connections but keeps existing ones open
    // We wait for a drain timeout for in-flight requests to finish
    logger.info({ drainTimeoutMs: DRAIN_TIMEOUT_MS }, "Waiting for in-flight requests to complete");
    await new Promise<void>((resolve) => {
      const drainTimer = setTimeout(() => {
        logger.warn("Drain timeout reached, forcing shutdown");
        resolve();
      }, DRAIN_TIMEOUT_MS);
      drainTimer.unref();

      // Check for active connections periodically
      const checkInterval = setInterval(() => {
        // httpServer.getConnections() is deprecated but we can track via gateway
        // For now, just wait for the drain timeout
      }, 1000);

      // Also wait for WebSocket connections to close gracefully
      // The gateway.shutdown() below will handle WS cleanup
      // We resolve after drain timeout or when gateway signals done
      setTimeout(() => {
        clearInterval(checkInterval);
        resolve();
      }, DRAIN_TIMEOUT_MS);
    });

    // Phase 3: Notify other instances we're shutting down
    const { getGameOwnership } = await import("./services/gameOwnership.js");
    const { getPubSub } = await import("./redis/pubsub.js");
    const ownership = getGameOwnership();
    const pubsubInstance = getPubSub();

    const ownedGames = await ownership.getOwnedGames();
    await pubsubInstance.notifyShutdown(ownedGames);

    // Stop timeout worker
    const { getTimeoutWorker } = await import("./workers/timeoutWorker.js");
    getTimeoutWorker().stop();

    // Stop matchmaker worker
    const { getMatchmakerWorker } = await import("./workers/matchmakerWorker.js");
    getMatchmakerWorker().stop();

    // Stop abandonment worker
    const { getAbandonmentWorker } = await import("./workers/abandonmentWorker.js");
    getAbandonmentWorker().stop();

    // Shutdown gateway (closes all WS connections gracefully)
    await gateway.shutdown();

    // Clear game actor queues
    gameActor.clear();

    // Clear game registry
    gameRegistry.clear();

    // Shutdown pub/sub
    await pubsubInstance.shutdown();

    // Shutdown game ownership (releases all owned games)
    await ownership.shutdown();

    await redis.quit();
    await closePool();
    clearTimeout(timer);
    audit.shutdown(instanceId, signal);
    logger.info("shutdown complete");
  }

  logger.info({ host: env.HOST, port: env.PORT, instanceId }, "listening");
  return { app, httpServer, gateway, shutdown };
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
  console.log("Starting server...", { env: { NODE_ENV: env.NODE_ENV, PORT: env.PORT } });
  logger.info("Starting server...");
  console.log("About to call startServer");
  const server = await startServer(env, logger);
  console.log("Server started successfully");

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
    const logger = createLogger({ level: "fatal" as Level });
    logger.error({ err: error }, "boot failed");
    process.exit(1);
  });
}