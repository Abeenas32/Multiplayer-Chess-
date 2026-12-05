import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import express, { type Express, type Request, type Response } from "express";
import { createServer, type Server as HttpServer } from "http";
import { Redis, type Redis as RedisClient } from "ioredis";
import { Pool } from "pg";
import { WebSocketServer } from "ws";
import { loadEnv, type Env } from "./config/env.js";
import { createLogger } from "./lib/logger.js";
import type { Logger, Level } from "pino";
import { createHttpApp } from "./http/server.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;
const WS_MAX_PAYLOAD = 16 * 1024;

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
  wss: WebSocketServer;
  shutdown: (signal: string) => Promise<void>;
}

export async function startServer(env: Env, logger: Logger): Promise<RunningServer> {
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: 10 });
  pool.on("error", (error: Error) => {
    logger.error({ err: error }, "postgres pool error");
  });

  const redis: RedisClient = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 5_000,
  });
  redis.on("error", (error: Error) => {
    logger.error({ err: error }, "redis error");
  });

  await pool.query("SELECT 1");
  await redis.connect();
  const pong = await redis.ping();
  if (pong !== "PONG") {
    throw new Error("Redis ping failed");
  }

  logger.info("Creating HTTP server with auth routes");
  const app = createHttpApp({ redis });
  logger.info("HTTP server created");

  const httpServer = createServer(app);

  await new Promise<void>((resolve, reject) => {
    httpServer.listen(env.PORT, env.HOST, (error?: Error) => {
      if (error) reject(error);
      else resolve();
    });
  });

  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws",
    perMessageDeflate: false,
    maxPayload: WS_MAX_PAYLOAD,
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

    for (const client of wss.clients) {
      client.close(1001, "server shutting down");
    }

    await new Promise<void>((resolve, reject) => {
      wss.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });

    await redis.quit();
    await pool.end();
    clearTimeout(timer);
    logger.info("shutdown complete");
  }

  logger.info({ host: env.HOST, port: env.PORT }, "listening");
  return { app, httpServer, wss, shutdown };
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