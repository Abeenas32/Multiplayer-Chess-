import express, { type Express, type Request, type Response, type NextFunction } from "express";
import helmet from "helmet";
import cors from "cors";
import { createAuthMiddleware } from "./middleware/authMiddleware.js";
import { metricsMiddleware } from "./plugins/metrics.js";
import { authRoutes } from "./routes/auth.js";
import { usersRoutes } from "./routes/users.js";
import { gamesRoutes } from "./routes/games.js";
import { leaderboardRoutes } from "./routes/leaderboard.js";
import { AuthService } from "../services/authService.js";
import { Redis } from "ioredis";
import { loadEnv } from "../config/env.js";
import { createLogger } from "../lib/logger.js";
import type { Level } from "pino";
import { getRateLimiter, httpLoginLimiter, httpRegisterLimiter, httpRefreshLimiter, httpGeneralLimiter } from "../lib/rateLimiter.js";
import { audit } from "../lib/audit.js";
import { getPool } from "../db/client.js";

export interface HttpServerDeps {
  redis: Redis;
}

// Wrapper to catch async errors and pass to Express error handler
function asyncHandler(fn: (request: Request, response: Response, next: NextFunction) => void | Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    Promise.resolve(fn(request, response, next)).catch(next);
  };
}

export function createHttpApp(deps: HttpServerDeps): Express {
  console.log("[DEBUG] createHttpApp: start");
  const env = loadEnv();
  console.log("[DEBUG] createHttpApp: loadEnv done");
  const logger = createLogger({ level: env.LOG_LEVEL === "silent" ? "fatal" : (env.LOG_LEVEL as Level) });
  console.log("[DEBUG] createHttpApp: createLogger done");

  const app = express();
  console.log("[DEBUG] createHttpApp: express() done");

  // Trust proxy for rate limiting and secure cookies behind reverse proxy (nginx)
  app.set("trust proxy", 1);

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
  const rateLimiter = getRateLimiter();

  // Login rate limiter
  app.use("/auth/login", (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? "unknown";
    void rateLimiter.consume(`ip:${ip}`, httpLoginLimiter).then((result) => {
      if (!result.allowed) {
        audit.httpRateLimited(ip, "/auth/login");
        return res.status(429).set("Retry-After", Math.ceil(result.retryAfterMs / 1000).toString()).send({
          error: "too_many_requests",
          message: "Too many login attempts, please try again later",
          retryAfter: result.retryAfterMs,
        });
      }
      res.set("X-RateLimit-Remaining", result.remaining.toString());
      next();
    }).catch(next);
  });

  // Register rate limiter
  app.use("/auth/register", (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? "unknown";
    void rateLimiter.consume(`ip:${ip}`, httpRegisterLimiter).then((result) => {
      if (!result.allowed) {
        audit.httpRateLimited(ip, "/auth/register");
        return res.status(429).set("Retry-After", Math.ceil(result.retryAfterMs / 1000).toString()).send({
          error: "too_many_requests",
          message: "Too many registration attempts, please try again later",
          retryAfter: result.retryAfterMs,
        });
      }
      res.set("X-RateLimit-Remaining", result.remaining.toString());
      next();
    }).catch(next);
  });

  // Refresh rate limiter
  app.use("/auth/refresh", (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? "unknown";
    void rateLimiter.consume(`ip:${ip}`, httpRefreshLimiter).then((result) => {
      if (!result.allowed) {
        return res.status(429).set("Retry-After", Math.ceil(result.retryAfterMs / 1000).toString()).send({
          error: "too_many_requests",
          message: "Too many refresh attempts, please try again later",
          retryAfter: result.retryAfterMs,
        });
      }
      res.set("X-RateLimit-Remaining", result.remaining.toString());
      next();
    }).catch(next);
  });

  // General auth endpoints rate limiter
  app.use("/auth", (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? "unknown";
    void rateLimiter.consume(`ip:${ip}`, httpGeneralLimiter).then((result) => {
      if (!result.allowed) {
        return res.status(429).set("Retry-After", Math.ceil(result.retryAfterMs / 1000).toString()).send({
          error: "too_many_requests",
          message: "Too many requests, please try again later",
          retryAfter: result.retryAfterMs,
        });
      }
      res.set("X-RateLimit-Remaining", result.remaining.toString());
      next();
    }).catch(next);
  });

  // Debug middleware to log all requests
  app.use((req, _res, next) => {
    console.log(`[server] ${req.method} ${req.path}`);
    next();
  });

  // Auth middleware - adds req.user if valid token
  // createAuthMiddleware returns async middleware; Express 5 handles promises, Express 4 needs wrapper
  app.use((req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(createAuthMiddleware(deps.redis)(req, res, next)).catch(next);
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

  // Metrics endpoint (no auth required)
  app.get("/metrics", (_request: Request, response: Response) => {
    // TODO: Add Prometheus metrics
    return response.status(200).send({ status: "ok" });
  });

  // Initialize auth service
  console.log("[DEBUG] createHttpApp: creating AuthService");
  const authService = new AuthService({ redis: deps.redis });
  console.log("[DEBUG] createHttpApp: AuthService created");

  // Register auth routes (rate limiting applied in middleware above)
  app.use("/auth", authRoutes(authService));

  // Register other routes
  app.use("/users", usersRoutes());
  app.use("/games", gamesRoutes());
  app.use("/leaderboard", leaderboardRoutes());

  // Error handler
  app.use((error: Error, _request: Request, response: Response, _next: NextFunction) => {
    logger.error({ err: error }, "Unhandled error");
    return response.status(500).send({ error: "internal_error", message: "Internal server error" });
  });

  logger.info("Express app created with all routes");

  // Debug: Print all registered routes
  interface ExpressLayer {
    route?: { methods: Record<string, boolean>; path: string };
    name?: string;
    handle?: { stack?: ExpressLayer[] };
    regexp?: RegExp;
  }

  interface RouterWithStack {
    stack?: ExpressLayer[];
  }

  const printRoutes = (layer: ExpressLayer, path: string = "") => {
    if (layer.route) {
      const methods = Object.keys(layer.route.methods).join(", ").toUpperCase();
      console.log(`${methods} ${path}${layer.route.path}`);
    } else if (layer.name === "router" && layer.handle?.stack) {
      const basePath = layer.regexp
        ? path + layer.regexp.toString().replace(/^\/\^\//, "").replace(/\/\?\(\?=\.\*\$\//, "").replace(/\\\//g, "/")
        : path;
      layer.handle.stack.forEach((stackLayer) => printRoutes(stackLayer, basePath));
    } else if (layer.handle && typeof layer.handle === "object" && "stack" in layer.handle && Array.isArray(layer.handle.stack)) {
      layer.handle.stack.forEach((stackLayer) => printRoutes(stackLayer, path));
    }
  };

  const router = app._router as RouterWithStack;
  router.stack?.forEach((layer) => printRoutes(layer));

  return app;
}