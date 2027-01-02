import express, { type Express, type Request, type Response, type NextFunction } from "express";
import helmet from "helmet";
import cors from "cors";
import { createAuthMiddleware } from "./middleware/authMiddleware.js";
import { metricsMiddleware, metricsHandler } from "./plugins/metrics.js";
import { authRoutes } from "./routes/auth.js";
import { usersRoutes } from "./routes/users.js";
import { gamesRoutes } from "./routes/games.js";
import { friendsRoutes, roomsRoutes } from "./routes/social.js";
import { ZodError } from "zod";
import { AppError } from "../lib/errors.js";
import { FriendService } from "../services/friendService.js";
import { OnlineService } from "../services/onlineService.js";
import { createRoomService } from "../services/roomService.js";
import { leaderboardRoutes } from "./routes/leaderboard.js";
import { AuthService } from "../services/authService.js";
import type { Redis } from "ioredis";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../lib/logger.js";
import type { Level } from "pino";
import { createRateLimiter, httpLoginLimiter, httpRegisterLimiter, httpRefreshLimiter, httpGeneralLimiter, type RateLimitConfig } from "../lib/rateLimiter.js";
import { audit } from "../lib/audit.js";
import { getPool } from "../db/client.js";

export interface HttpServerDeps {
  redis: Redis;
  online?: OnlineService;
}

// Wrapper to catch async errors and pass to Express error handler
function asyncHandler(fn: (request: Request, response: Response, next: NextFunction) => void | Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    Promise.resolve(fn(request, response, next)).catch(next);
  };
}

export function createHttpApp(deps: HttpServerDeps): Express {
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL === "silent" ? "fatal" : (env.LOG_LEVEL as Level) });

  const app = express();

  // Trust proxy for rate limiting and secure cookies behind reverse proxy (nginx)
  app.set("trust proxy", 1);
  const ipHeader = env.CLIENT_IP_HEADER;
  if (ipHeader) {
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const ip = req.get(ipHeader);
      if (ip) Object.defineProperty(req, "ip", { value: ip, configurable: true });
      next();
    });
  }

  // Security headers
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        mediaSrc: ["'self'"],
        frameSrc: ["'none'"],
      },
    },
    hsts: {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true,
    },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  }));

  // CORS - only allow configured origins
  const allowedOrigins = env.ALLOWED_ORIGINS?.split(",").map((o) => o.trim()) ?? [];
  // Handle "*" wildcard for allowing all origins (cors package requires string "*" or boolean true, not array ["*"])
  const corsOrigin = allowedOrigins.includes("*") ? "*" : (allowedOrigins.length > 0 ? allowedOrigins : false);
  app.use(cors({
    origin: corsOrigin,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }));

  // Body parsing with size limit
  app.use(express.json({ limit: "1mb" }));

  // Metrics middleware
  app.use(metricsMiddleware);

  // Redis-backed rate limiting for auth endpoints
  const rateLimiter = createRateLimiter(deps.redis);
  const limit = (config: RateLimitConfig, message: string, auditPath?: string) =>
    (req: Request, res: Response, next: NextFunction): void => {
      const ip = req.ip ?? "unknown";
      rateLimiter.consume(`ip:${ip}`, config).then((result) => {
        if (!result.allowed) {
          if (auditPath) audit.httpRateLimited(ip, auditPath);
          res.status(429).set("Retry-After", Math.ceil(result.retryAfterMs / 1000).toString()).send({
            error: "too_many_requests",
            message,
            retryAfter: result.retryAfterMs,
          });
          return;
        }
        res.set("X-RateLimit-Remaining", result.remaining.toString());
        next();
      }).catch(next);
    };

  app.use("/auth/login", limit(httpLoginLimiter, "Too many login attempts, please try again later", "/auth/login"));
  app.use("/auth/register", limit(httpRegisterLimiter, "Too many registration attempts, please try again later", "/auth/register"));
  app.use("/auth/refresh", limit(httpRefreshLimiter, "Too many refresh attempts, please try again later"));
  app.use("/auth", limit(httpGeneralLimiter, "Too many requests, please try again later"));

  // Auth middleware - adds req.user if valid token
  // createAuthMiddleware returns async middleware; Express 5 handles promises, Express 4 needs wrapper
  const authMiddleware = createAuthMiddleware(deps.redis);
  app.use((req: Request, res: Response, next: NextFunction) => {
    authMiddleware(req, res, next).catch(next);
  });

  // Health check (no auth required, no rate limit) - liveness probe
  app.get("/health", (_request: Request, response: Response) => {
    return response.status(200).send({ status: "ok" });
  });

  // Readiness probe - checks DB and Redis connectivity
  app.get("/ready", asyncHandler(async (_request: Request, response: Response): Promise<void> => {
    // Check database connectivity
    const pool = getPool();
    await pool.query("SELECT 1");

    // Check Redis connectivity
    const pong = await deps.redis.ping();
    if (pong !== "PONG") {
      response.status(503).send({ status: "unavailable", reason: "redis_ping_failed" });
      return;
    }

    response.status(200).send({ status: "ready" });
  }));

  // Prometheus metrics (needs METRICS_TOKEN in production)
  app.get("/metrics", (request: Request, response: Response) => {
    void metricsHandler(request, response);
  });

  // Initialize auth service
  const authService = new AuthService({ redis: deps.redis });

  // Register auth routes (rate limiting applied in middleware above)
  app.use("/auth", authRoutes(authService));

  // Register other routes
  app.use("/users", usersRoutes());
  app.use("/games", gamesRoutes());
  app.use("/leaderboard", leaderboardRoutes(deps.redis));
  const online = deps.online ?? new OnlineService(deps.redis, "http");
  app.use("/friends", friendsRoutes(new FriendService(online)));
  app.use("/rooms", roomsRoutes(createRoomService(deps.redis, online)));

  // Error handler
  app.use((error: Error, _request: Request, response: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      return response.status(error.status).send({ error: error.code, message: error.message });
    }
    if (error instanceof ZodError) {
      return response.status(400).send({ error: "validation_error", message: "Invalid input", details: error.flatten() });
    }
    logger.error({ err: error }, "Unhandled error");
    return response.status(500).send({ error: "internal_error", message: "Internal server error" });
  });

  logger.info("Express app created with all routes");

  return app;
}