/**
 * Structured audit logging for security events.
 * Logs authentication, authorization, rate limiting, and abuse detection events.
 */
import { createLogger } from "./logger.js";

const auditLogger = createLogger({ name: "audit", level: "info" });

export type AuditEventType =
  | "auth.login.success"
  | "auth.login.failure"
  | "auth.register.success"
  | "auth.register.failure"
  | "auth.guest.success"
  | "auth.refresh.success"
  | "auth.refresh.failure"
  | "auth.logout"
  | "auth.token.revoked"
  | "ws.connect"
  | "ws.disconnect"
  | "ws.auth.failure"
  | "ws.rate_limited"
  | "ws.backpressure"
  | "ws.invalid_message"
  | "game.move"
  | "game.resign"
  | "game.draw.offer"
  | "game.draw.accept"
  | "game.draw.decline"
  | "game.timeout"
  | "game.abandonment"
  | "game.join"
  | "queue.join"
  | "queue.leave"
  | "rate_limit.http"
  | "rate_limit.ws"
  | "abuse.suspicious_activity"
  | "abuse.brute_force"
  | "abuse.token_replay"
  | "security.origin_rejected"
  | "security.token_expired"
  | "security.token_invalid"
  | "system.startup"
  | "system.shutdown"
  | "system.error";

export interface AuditEvent {
  type: AuditEventType;
  timestamp: string; // ISO 8601
  userId?: string;
  username?: string;
  ip?: string;
  gameId?: string;
  sessionId?: string;
  details?: Record<string, unknown>;
  severity: "info" | "warn" | "error" | "critical";
  instanceId?: string;
}

export interface AuditLogOptions {
  type: AuditEventType;
  userId?: string;
  username?: string;
  ip?: string;
  gameId?: string;
  sessionId?: string;
  details?: Record<string, unknown>;
  severity?: "info" | "warn" | "error" | "critical";
  instanceId?: string;
}

/**
 * Log an audit event with structured JSON.
 */
export function auditLog(options: AuditLogOptions): void {
  const event: AuditEvent = {
    type: options.type,
    timestamp: new Date().toISOString(),
    userId: options.userId,
    username: options.username,
    ip: options.ip,
    gameId: options.gameId,
    sessionId: options.sessionId,
    details: options.details,
    severity: options.severity ?? "info",
    instanceId: options.instanceId ?? process.env.INSTANCE_ID,
  };

  // Remove undefined fields for cleaner logs
  Object.keys(event).forEach((key) => {
    if (event[key as keyof AuditEvent] === undefined) {
      delete event[key as keyof AuditEvent];
    }
  });

  // Log at appropriate level based on severity
  switch (event.severity) {
    case "critical":
    case "error":
      auditLogger.error(event);
      break;
    case "warn":
      auditLogger.warn(event);
      break
    default:
      auditLogger.info(event);
  }
}

// ============ Convenience Helpers ============

export const audit = {
  // Authentication events
  loginSuccess: (userId: string, username: string, ip: string, instanceId?: string) =>
    auditLog({ type: "auth.login.success", userId, username, ip, severity: "info", instanceId }),

  loginFailure: (username: string, ip: string, reason: string, instanceId?: string) =>
    auditLog({ type: "auth.login.failure", username, ip, details: { reason }, severity: "warn", instanceId }),

  registerSuccess: (userId: string, username: string, ip: string, instanceId?: string) =>
    auditLog({ type: "auth.register.success", userId, username, ip, severity: "info", instanceId }),

  registerFailure: (username: string, ip: string, reason: string, instanceId?: string) =>
    auditLog({ type: "auth.register.failure", username, ip, details: { reason }, severity: "warn", instanceId }),

  guestSuccess: (userId: string, username: string, ip: string, instanceId?: string) =>
    auditLog({ type: "auth.guest.success", userId, username, ip, severity: "info", instanceId }),

  refreshSuccess: (userId: string, ip: string, instanceId?: string) =>
    auditLog({ type: "auth.refresh.success", userId, ip, severity: "info", instanceId }),

  refreshFailure: (userId: string, ip: string, reason: string, instanceId?: string) =>
    auditLog({ type: "auth.refresh.failure", userId, ip, details: { reason }, severity: "warn", instanceId }),

  logout: (userId: string, ip: string, instanceId?: string) =>
    auditLog({ type: "auth.logout", userId, ip, severity: "info", instanceId }),

  tokenRevoked: (userId: string, reason: string, instanceId?: string) =>
    auditLog({ type: "auth.token.revoked", userId, details: { reason }, severity: "warn", instanceId }),

  // WebSocket events
  wsConnect: (userId: string, username: string, ip: string, sessionId: string, instanceId?: string) =>
    auditLog({ type: "ws.connect", userId, username, ip, sessionId, severity: "info", instanceId }),

  wsDisconnect: (userId: string, sessionId: string, code: number, reason: string, instanceId?: string) =>
    auditLog({ type: "ws.disconnect", userId, sessionId, details: { code, reason }, severity: "info", instanceId }),

  wsAuthFailure: (ip: string, reason: string, instanceId?: string) =>
    auditLog({ type: "ws.auth.failure", ip, details: { reason }, severity: "warn", instanceId }),

  wsRateLimited: (userId: string, scope: string, ip?: string, instanceId?: string) =>
    auditLog({ type: "ws.rate_limited", userId, ip, details: { scope }, severity: "warn", instanceId }),

  wsBackpressure: (userId: string, sessionId: string, bufferedAmount: number, instanceId?: string) =>
    auditLog({ type: "ws.backpressure", userId, sessionId, details: { bufferedAmount }, severity: "warn", instanceId }),

  wsInvalidMessage: (userId: string, sessionId: string, messageType: string, error: string, instanceId?: string) =>
    auditLog({ type: "ws.invalid_message", userId, sessionId, details: { messageType, error }, severity: "warn", instanceId }),

  // Game events
  gameMove: (userId: string, gameId: string, ply: number, move: string, instanceId?: string) =>
    auditLog({ type: "game.move", userId, gameId, details: { ply, move }, severity: "info", instanceId }),

  gameResign: (userId: string, gameId: string, instanceId?: string) =>
    auditLog({ type: "game.resign", userId, gameId, severity: "info", instanceId }),

  gameDrawOffer: (userId: string, gameId: string, instanceId?: string) =>
    auditLog({ type: "game.draw.offer", userId, gameId, severity: "info", instanceId }),

  gameDrawAccept: (userId: string, gameId: string, instanceId?: string) =>
    auditLog({ type: "game.draw.accept", userId, gameId, severity: "info", instanceId }),

  gameDrawDecline: (userId: string, gameId: string, instanceId?: string) =>
    auditLog({ type: "game.draw.decline", userId, gameId, severity: "info", instanceId }),

  gameTimeout: (userId: string, gameId: string, instanceId?: string) =>
    auditLog({ type: "game.timeout", userId, gameId, severity: "info", instanceId }),

  gameAbandonment: (userId: string, gameId: string, instanceId?: string) =>
    auditLog({ type: "game.abandonment", userId, gameId, severity: "warn", instanceId }),

  gameJoin: (userId: string, gameId: string, instanceId?: string) =>
    auditLog({ type: "game.join", userId, gameId, severity: "info", instanceId }),

  // Queue events
  queueJoin: (userId: string, bucket: string, rating: number, instanceId?: string) =>
    auditLog({ type: "queue.join", userId, details: { bucket, rating }, severity: "info", instanceId }),

  queueLeave: (userId: string, bucket: string, instanceId?: string) =>
    auditLog({ type: "queue.leave", userId, details: { bucket }, severity: "info", instanceId }),

  // Rate limiting
  httpRateLimited: (ip: string, path: string, instanceId?: string) =>
    auditLog({ type: "rate_limit.http", ip, details: { path }, severity: "warn", instanceId }),

  wsRateLimitedScope: (userId: string, scope: string, ip?: string, instanceId?: string) =>
    auditLog({ type: "rate_limit.ws", userId, ip, details: { scope }, severity: "warn", instanceId }),

  // Abuse detection
  suspiciousActivity: (userId: string, ip: string, pattern: string, details: Record<string, unknown>, instanceId?: string) =>
    auditLog({ type: "abuse.suspicious_activity", userId, ip, details: { pattern, ...details }, severity: "error", instanceId }),

  bruteForce: (ip: string, username: string, attempts: number, instanceId?: string) =>
    auditLog({ type: "abuse.brute_force", username, ip, details: { attempts }, severity: "critical", instanceId }),

  tokenReplay: (userId: string, ip: string, instanceId?: string) =>
    auditLog({ type: "abuse.token_replay", userId, ip, severity: "critical", instanceId }),

  // Security
  originRejected: (origin: string, ip: string, instanceId?: string) =>
    auditLog({ type: "security.origin_rejected", ip, details: { origin }, severity: "warn", instanceId }),

  tokenExpired: (userId: string, ip: string, instanceId?: string) =>
    auditLog({ type: "security.token_expired", userId, ip, severity: "info", instanceId }),

  tokenInvalid: (ip: string, reason: string, instanceId?: string) =>
    auditLog({ type: "security.token_invalid", ip, details: { reason }, severity: "warn", instanceId }),

  // System
  startup: (instanceId?: string) =>
    auditLog({ type: "system.startup", severity: "info", instanceId }),

  shutdown: (instanceId?: string, reason?: string) =>
    auditLog({ type: "system.shutdown", severity: "info", instanceId, details: { reason } }),

  error: (error: Error, context: Record<string, unknown>, instanceId?: string) =>
    auditLog({ type: "system.error", severity: "error", instanceId, details: { message: error.message, stack: error.stack, ...context } }),
};

// ============ Abuse Detection Helpers ============

/**
 * In-memory tracking for abuse detection patterns.
 * In production, use Redis for distributed tracking.
 */
interface AbuseTracker {
  loginFailures: Map<string, { count: number; firstAttempt: number; usernames: Set<string> }>;
  wsRateLimitHits: Map<string, { count: number; firstHit: number }>;
  tokenReplays: Map<string, number>;
}

const abuseTracker: AbuseTracker = {
  loginFailures: new Map(),
  wsRateLimitHits: new Map(),
  tokenReplays: new Map(),
};

const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const BRUTE_FORCE_THRESHOLD = 10; // failures in window
const WS_RATE_LIMIT_THRESHOLD = 50; // hits in window

// Periodic cleanup
setInterval(() => {
  const now = Date.now();

  // Clean login failures
  for (const [ip, data] of abuseTracker.loginFailures) {
    if (now - data.firstAttempt > LOGIN_FAILURE_WINDOW_MS) {
      abuseTracker.loginFailures.delete(ip);
    }
  }

  // Clean WS rate limit hits
  for (const [userId, data] of abuseTracker.wsRateLimitHits) {
    if (now - data.firstHit > 60 * 1000) {
      abuseTracker.wsRateLimitHits.delete(userId);
    }
  }

  // Clean token replays
  for (const [token, timestamp] of abuseTracker.tokenReplays) {
    if (now - timestamp > 60 * 60 * 1000) { // 1 hour
      abuseTracker.tokenReplays.delete(token);
    }
  }
}, CLEANUP_INTERVAL_MS).unref();

/**
 * Track login failure for brute force detection.
 */
export function trackLoginFailure(ip: string, username: string, instanceId?: string): void {
  const now = Date.now();
  const existing = abuseTracker.loginFailures.get(ip) ?? { count: 0, firstAttempt: now, usernames: new Set<string>() };

  existing.count++;
  existing.usernames.add(username);

  // If first attempt, set timestamp
  if (existing.count === 1) {
    existing.firstAttempt = now;
  }

  abuseTracker.loginFailures.set(ip, existing);

  // Check for brute force
  if (existing.count >= BRUTE_FORCE_THRESHOLD) {
    audit.bruteForce(ip, username, existing.count, instanceId);
    // Reset to avoid repeated alerts
    existing.count = 0;
  }
}

/**
 * Track WS rate limit hit for abuse detection.
 */
export function trackWsRateLimitHit(userId: string, instanceId?: string): void {
  const now = Date.now();
  const existing = abuseTracker.wsRateLimitHits.get(userId) ?? { count: 0, firstHit: now };

  existing.count++;
  if (existing.count === 1) {
    existing.firstHit = now;
  }

  abuseTracker.wsRateLimitHits.set(userId, existing);

  if (existing.count >= WS_RATE_LIMIT_THRESHOLD) {
    audit.suspiciousActivity(userId, "", "ws_rate_limit_excessive", { count: existing.count }, instanceId);
  }
}

/**
 * Track token replay attempt.
 */
export function trackTokenReplay(tokenHash: string, userId: string, ip: string, instanceId?: string): void {
  const now = Date.now();
  const existing = abuseTracker.tokenReplays.get(tokenHash);

  if (existing && now - existing < 5000) {
    // Token replayed within 5 seconds - suspicious
    audit.tokenReplay(userId, ip, instanceId);
  }

  abuseTracker.tokenReplays.set(tokenHash, now);
}

/**
 * Reset login failure tracking for IP (on successful login).
 */
export function clearLoginFailures(ip: string): void {
  abuseTracker.loginFailures.delete(ip);
}