/**
 * Prometheus metrics collection for HTTP, WebSocket, and game events.
 * Exposes /metrics endpoint in Prometheus exposition format.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { Registry, Counter, Gauge, Histogram, collectDefaultMetrics } from "prom-client";
import type { Request, Response, NextFunction, Router } from "express";

interface RouteWithPath extends Router {
  path: string;
}

const register = new Registry();

// Collect default Node.js metrics (memory, CPU, event loop, etc.)
collectDefaultMetrics({ register, prefix: "chess_" });

// ============ HTTP Metrics ============

export const httpRequestsTotal = new Counter({
  name: "chess_http_requests_total",
  help: "Total HTTP requests",
  labelNames: ["method", "path", "status"],
  registers: [register],
});

export const httpRequestDuration = new Histogram({
  name: "chess_http_request_duration_seconds",
  help: "HTTP request duration in seconds",
  labelNames: ["method", "path"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register],
});

export const httpRequestSize = new Histogram({
  name: "chess_http_request_size_bytes",
  help: "HTTP request size in bytes",
  labelNames: ["method", "path"],
  buckets: [100, 500, 1000, 5000, 10000, 50000, 100000],
  registers: [register],
});

export const httpResponseSize = new Histogram({
  name: "chess_http_response_size_bytes",
  help: "HTTP response size in bytes",
  labelNames: ["method", "path"],
  buckets: [100, 500, 1000, 5000, 10000, 50000, 100000],
  registers: [register],
});

// ============ WebSocket Metrics ============

export const wsConnectionsActive = new Gauge({
  name: "chess_ws_connections_active",
  help: "Active WebSocket connections",
  registers: [register],
});

export const wsConnectionsTotal = new Counter({
  name: "chess_ws_connections_total",
  help: "Total WebSocket connections established",
  registers: [register],
});

export const wsDisconnectionsTotal = new Counter({
  name: "chess_ws_disconnections_total",
  help: "Total WebSocket disconnections",
  labelNames: ["code", "reason"],
  registers: [register],
});

export const wsMessagesReceived = new Counter({
  name: "chess_ws_messages_received_total",
  help: "WebSocket messages received",
  labelNames: ["type"],
  registers: [register],
});

export const wsMessagesSent = new Counter({
  name: "chess_ws_messages_sent_total",
  help: "WebSocket messages sent",
  labelNames: ["type"],
  registers: [register],
});

export const wsMessageSize = new Histogram({
  name: "chess_ws_message_size_bytes",
  help: "WebSocket message size in bytes",
  labelNames: ["direction", "type"],
  buckets: [50, 100, 250, 500, 1000, 2000, 5000, 10000],
  registers: [register],
});

export const wsRateLimited = new Counter({
  name: "chess_ws_rate_limited_total",
  help: "WebSocket connections rate limited",
  labelNames: ["scope"],
  registers: [register],
});

export const wsBackpressure = new Counter({
  name: "chess_ws_backpressure_total",
  help: "WebSocket connections closed due to backpressure",
  registers: [register],
});

// ============ Game Metrics ============

export const gamesActive = new Gauge({
  name: "chess_games_active",
  help: "Active games in memory",
  registers: [register],
});

export const gamesCreatedTotal = new Counter({
  name: "chess_games_created_total",
  help: "Total games created",
  labelNames: ["time_control"],
  registers: [register],
});

export const gamesFinishedTotal = new Counter({
  name: "chess_games_finished_total",
  help: "Total games finished",
  labelNames: ["result", "reason", "time_control"],
  registers: [register],
});

export const gameDuration = new Histogram({
  name: "chess_game_duration_seconds",
  help: "Game duration in seconds",
  labelNames: ["time_control", "result"],
  buckets: [10, 30, 60, 120, 300, 600, 1800, 3600],
  registers: [register],
});

export const moveLatency = new Histogram({
  name: "chess_move_latency_seconds",
  help: "Move processing latency in seconds",
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
  registers: [register],
});

export const movesTotal = new Counter({
  name: "chess_moves_total",
  help: "Total moves made",
  labelNames: ["time_control"],
  registers: [register],
});

export const drawOffersTotal = new Counter({
  name: "chess_draw_offers_total",
  help: "Total draw offers",
  labelNames: ["time_control", "outcome"],
  registers: [register],
});

// ============ Matchmaking Metrics ============

export const queueSize = new Gauge({
  name: "chess_queue_size",
  help: "Players in matchmaking queue",
  labelNames: ["bucket"],
  registers: [register],
});

export const queueJoinsTotal = new Counter({
  name: "chess_queue_joins_total",
  help: "Total queue join attempts",
  labelNames: ["bucket", "result"],
  registers: [register],
});

export const matchesMadeTotal = new Counter({
  name: "chess_matches_made_total",
  help: "Total matches created",
  labelNames: ["bucket"],
  registers: [register],
});

export const matchmakingLatency = new Histogram({
  name: "chess_matchmaking_latency_seconds",
  help: "Time from queue join to match",
  labelNames: ["bucket"],
  buckets: [1, 5, 10, 30, 60, 120, 300],
  registers: [register],
});

// ============ Authentication Metrics ============

export const authAttemptsTotal = new Counter({
  name: "chess_auth_attempts_total",
  help: "Total authentication attempts",
  labelNames: ["type", "result"],
  registers: [register],
});

export const activeUsers = new Gauge({
  name: "chess_active_users",
  help: "Currently authenticated users",
  registers: [register],
});

export const tokenRefreshesTotal = new Counter({
  name: "chess_token_refreshes_total",
  help: "Total token refreshes",
  labelNames: ["result"],
  registers: [register],
});

// ============ Rate Limiting Metrics ============

export const rateLimitRejected = new Counter({
  name: "chess_rate_limit_rejected_total",
  help: "Total rate limited requests",
  labelNames: ["scope"],
  registers: [register],
});

export const rateLimitRemaining = new Gauge({
  name: "chess_rate_limit_remaining",
  help: "Current rate limit remaining tokens",
  labelNames: ["scope", "identifier"],
  registers: [register],
});

// ============ Database Metrics ============

export const dbQueryDuration = new Histogram({
  name: "chess_db_query_duration_seconds",
  help: "Database query duration in seconds",
  labelNames: ["operation", "table"],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
  registers: [register],
});

export const dbQueriesTotal = new Counter({
  name: "chess_db_queries_total",
  help: "Total database queries",
  labelNames: ["operation", "table", "result"],
  registers: [register],
});

export const dbPoolSize = new Gauge({
  name: "chess_db_pool_size",
  help: "Database connection pool size",
  labelNames: ["state"],
  registers: [register],
});

// ============ Redis Metrics ============

export const redisCommandsTotal = new Counter({
  name: "chess_redis_commands_total",
  help: "Total Redis commands",
  labelNames: ["command", "result"],
  registers: [register],
});

export const redisCommandDuration = new Histogram({
  name: "chess_redis_command_duration_seconds",
  help: "Redis command duration in seconds",
  labelNames: ["command"],
  buckets: [0.0005, 0.001, 0.005, 0.01, 0.025, 0.05, 0.1],
  registers: [register],
});

// ============ System Metrics ============

export const uptime = new Gauge({
  name: "chess_uptime_seconds",
  help: "Server uptime in seconds",
  registers: [register],
});

const startTime = Date.now();
setInterval(() => {
  uptime.set((Date.now() - startTime) / 1000);
}, 10000);

// ============ Express Middleware ============

/**
 * Express middleware to collect HTTP metrics.
 * Adds request duration, sizes, and status code tracking.
 */
export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startHr = process.hrtime.bigint();

  // Track request size
  let requestSize = 0;
  req.on("data", (chunk: Buffer) => {
    requestSize += chunk.length;
  });

  // Capture response
  const originalSend = res.send;
  let responseSize = 0;

  res.send = function (body?: unknown): Response {
    if (body) {
      responseSize = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(String(body));
    }
    return originalSend.call(this, body);
  };

  res.on("finish", () => {
    const durationNs = Number(process.hrtime.bigint() - startHr);
    const durationSec = durationNs / 1e9;

    const method = req.method;
    const route = req.route as RouteWithPath | undefined;
    const path = route?.path ?? req.path;
    const statusCode = res.statusCode;

    httpRequestsTotal.inc({ method, path, status: statusCode.toString() });
    httpRequestDuration.observe({ method, path }, durationSec);

    if (requestSize > 0) {
      httpRequestSize.observe({ method, path }, requestSize);
    }
    if (responseSize > 0) {
      httpResponseSize.observe({ method, path }, responseSize);
    }
  });

  next();
}

/** Open in development. In production only with METRICS_TOKEN, as `Authorization: Bearer`. */
function mayReadMetrics(req: Request): boolean {
  const { METRICS_TOKEN: token, NODE_ENV } = process.env;
  if (!token) return NODE_ENV !== "production";
  const digest = (text: string): Buffer => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(req.headers.authorization ?? ""), digest(`Bearer ${token}`));
}

/**
 * Metrics endpoint handler - returns Prometheus exposition format.
 */
export async function metricsHandler(req: Request, res: Response): Promise<void> {
  if (!mayReadMetrics(req)) {
    res.status(404).send({ error: "not_found", message: "Route not found" });
    return;
  }
  try {
    res.set("Content-Type", register.contentType);
    const metrics = await register.metrics();
    res.send(metrics);
  } catch (error) {
    res.status(500).send("Failed to generate metrics");
  }
}

/**
 * Get the Prometheus registry for custom metrics.
 */
export function getRegistry(): Registry {
  return register;
}

/**
 * Helper to increment WS connections gauge.
 */
export function incWsConnections(): void {
  wsConnectionsActive.inc();
  wsConnectionsTotal.inc();
}

export function decWsConnections(code?: number, reason?: string): void {
  wsConnectionsActive.dec();
  if (code && reason) {
    wsDisconnectionsTotal.inc({ code: code.toString(), reason });
  }
}

/**
 * Helper to track WS messages.
 */
export function trackWsMessage(direction: "received" | "sent", type: string, size?: number): void {
  if (direction === "received") {
    wsMessagesReceived.inc({ type });
  } else {
    wsMessagesSent.inc({ type });
  }
  if (size) {
    wsMessageSize.observe({ direction, type }, size);
  }
}

/**
 * Helper to track rate limit rejections.
 */
export function trackRateLimit(scope: string): void {
  wsRateLimited.inc({ scope });
  rateLimitRejected.inc({ scope });
}

/**
 * Helper to track game creation.
 */
export function trackGameCreated(timeControl: string): void {
  gamesCreatedTotal.inc({ time_control: timeControl });
  gamesActive.inc();
}

/**
 * Helper to track game finished.
 */
export function trackGameFinished(result: string, reason: string, timeControl: string, durationSec: number): void {
  gamesFinishedTotal.inc({ result, reason, time_control: timeControl });
  gameDuration.observe({ time_control: timeControl, result }, durationSec);
  gamesActive.dec();
}

/**
 * Helper to track move.
 */
export function trackMove(timeControl: string, latencySec: number): void {
  movesTotal.inc({ time_control: timeControl });
  moveLatency.observe({}, latencySec);
}

/**
 * Helper to track queue size.
 */
export function trackQueueSize(bucket: string, size: number): void {
  queueSize.set({ bucket }, size);
}

/**
 * Helper to track auth attempt.
 */
export function trackAuthAttempt(type: "login" | "register" | "guest" | "refresh", result: "success" | "failure"): void {
  authAttemptsTotal.inc({ type, result });
}