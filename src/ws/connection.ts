/**
 * WebSocket Connection wrapper with rate limiting, backpressure handling,
 * and message parsing/serialization.
 */
import { WebSocket } from "ws";
import { createLogger } from "../lib/logger.js";
import type { ClientMessage, ServerMessage, ClientAuthMessage, ClientGameJoinMessage } from "./protocol.js";
import { parseClientMessage, serializeServerMessage } from "./protocol.js";
import { RedisKeys } from "../redis/keys.js";
import type { Redis } from "ioredis";

const logger = createLogger({ level: "info" });

/** Maximum WebSocket message size (16 KB) */
export const WS_MAX_PAYLOAD = 16 * 1024;

/** Global rate limit: max messages per window */
const GLOBAL_RATE_LIMIT_MAX = 50;
/** Global rate limit window in milliseconds */
const GLOBAL_RATE_LIMIT_WINDOW_MS = 10_000;

/** Per-action rate limits (max requests per window) */
const ACTION_RATE_LIMITS: Record<string, { max: number; windowMs: number }> = {
  "queue.join": { max: 5, windowMs: 60_000 },       // 5 queue joins per minute
  "queue.leave": { max: 10, windowMs: 60_000 },     // 10 queue leaves per minute
  "game.join": { max: 10, windowMs: 60_000 },       // 10 game joins per minute
  "game.move": { max: 60, windowMs: 60_000 },       // 60 moves per minute (1/sec avg)
  "game.resign": { max: 5, windowMs: 60_000 },      // 5 resigns per minute
  "game.draw.offer": { max: 10, windowMs: 60_000 }, // 10 draw offers per minute
  "game.draw.accept": { max: 10, windowMs: 60_000 },
  "game.draw.decline": { max: 10, windowMs: 60_000 },
  "ping": { max: 30, windowMs: 60_000 },            // 30 pings per minute
};

/** Backpressure threshold: drop connection if bufferedAmount exceeds this */
const BACKPRESSURE_THRESHOLD = 1024 * 1024; // 1 MB

/** Callback type for forwarding client messages to handlers */
type ClientMessageHandler = (message: ClientMessage) => Promise<void>;

/** Per-action token bucket state */
interface ActionRateLimitState {
  tokens: number;
  lastRefill: number;
}

export interface ConnectionDeps {
  redis: Redis;
  userId: string;
  username: string;
  send: ClientMessageHandler;
  close: (code: number, reason: string) => void;
}

export class Connection {
  private readonly socket: WebSocket;
  private readonly deps: ConnectionDeps;
  private authenticated = false;
  private currentGameId: string | null = null;
  private globalRateLimitTokens: number;
  private globalRateLimitLastRefill: number;
  private readonly actionRateLimits: Map<string, ActionRateLimitState> = new Map();
  private readonly heartbeatTimer: NodeJS.Timeout;
  private closed = false;

  constructor(socket: WebSocket, deps: ConnectionDeps) {
    this.socket = socket;
    this.deps = deps;
    this.globalRateLimitTokens = GLOBAL_RATE_LIMIT_MAX;
    this.globalRateLimitLastRefill = Date.now();

    // Configure socket
    this.socket.binaryType = "arraybuffer";

    // Set up event handlers
    this.socket.on("message", (data) => { void this.onMessage(data); });
    this.socket.on("close", this.onClose.bind(this));
    this.socket.on("error", this.onError.bind(this));

    // Start heartbeat (ping every 20s)
    this.heartbeatTimer = setInterval(() => this.sendPing(), 20_000);
    this.heartbeatTimer.unref();

    logger.debug({ userId: deps.userId }, "WebSocket connection established");
  }

  /** Handle incoming WebSocket message */
  private async onMessage(rawData: Buffer | ArrayBuffer | Buffer[]): Promise<void> {
    if (this.closed) return;

    // Check global rate limit
    if (!this.consumeGlobalRateLimit()) {
      logger.warn({ userId: this.deps.userId }, "Global rate limit exceeded, closing connection");
      this.close(1009, "rate_limit_exceeded");
      return;
    }

    // Parse message
    let message: ClientMessage;
    try {
      const text = Buffer.isBuffer(rawData)
        ? rawData.toString("utf8")
        : Buffer.from(rawData as ArrayBuffer).toString("utf8");
      message = parseClientMessage(JSON.parse(text));
    } catch (error) {
      logger.warn({ userId: this.deps.userId, err: error }, "Invalid message format");
      this.sendError("malformed_message", "Invalid message format");
      return;
    }

    // Check backpressure before processing
    if (this.socket.bufferedAmount > BACKPRESSURE_THRESHOLD) {
      logger.warn({ userId: this.deps.userId, buffered: this.socket.bufferedAmount }, "Backpressure threshold exceeded");
      this.close(1009, "backpressure");
      return;
    }

    // Check per-action rate limit
    if (!this.consumeActionRateLimit(message.type)) {
      logger.warn({ userId: this.deps.userId, action: message.type }, "Action rate limit exceeded");
      this.sendError("rate_limit_exceeded", `Too many ${message.type} requests`);
      return;
    }

    // Route to handler
    await this.handleMessage(message);
  }

  /** Route message to appropriate handler */
  private async handleMessage(message: ClientMessage): Promise<void> {
    // Auth must be first message
    if (!this.authenticated && message.type !== "auth") {
      this.sendError("not_authenticated", "First message must be auth");
      this.close(1008, "not_authenticated");
      return;
    }

    switch (message.type) {
      case "auth":
        // Already authenticated - ignore duplicate
        if (this.authenticated) {
          this.sendError("already_authenticated", "Already authenticated");
          return;
        }
        this.handleAuth(message);
        break;

      case "queue.join":
      case "queue.leave":
        await this.deps.send(message);
        break;

      case "game.join":
        await this.handleGameJoin(message);
        break;

      case "game.move":
      case "game.resign":
      case "game.draw.offer":
      case "game.draw.accept":
      case "game.draw.decline":
        if (!this.currentGameId || this.currentGameId !== message.gameId) {
          this.sendError("not_in_game", "Not a participant in this game");
          return;
        }
        await this.deps.send(message);
        break;

      case "ping":
        this.sendPong(message.ts);
        break;
    }
  }

  /** Handle auth message */
  private handleAuth(_message: ClientAuthMessage): void {
    // Token verification happens during upgrade - this is just acknowledgment
    this.authenticated = true;
    this.sendServerMessage({
      type: "auth.ok",
      userId: this.deps.userId,
      username: this.deps.username,
    });
    logger.info({ userId: this.deps.userId }, "WebSocket authenticated");
  }

  /** Handle game.join - track current game for validation */
  private async handleGameJoin(message: ClientGameJoinMessage): Promise<void> {
    this.currentGameId = message.gameId;
    // Track presence in Redis for disconnect handling
    await this.deps.redis.set(
      RedisKeys.presence(this.deps.userId, message.gameId),
      "connected",
      "EX",
      35, // Slightly longer than 30s grace period
    );
    await this.deps.redis.sadd(RedisKeys.gamePlayers(message.gameId), this.deps.userId);
    await this.deps.send(message);
  }

  /** Send a server message */
  sendServerMessage(message: ServerMessage): void {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN) return;

    try {
      const data = serializeServerMessage(message);
      this.socket.send(data);
    } catch (error) {
      logger.error({ userId: this.deps.userId, err: error }, "Failed to send message");
    }
  }

  /** Send error message */
  sendError(code: string, message: string): void {
    this.sendServerMessage({ type: "error", code, message });
  }

  /** Send ping */
  private sendPing(): void {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN) return;
    this.sendServerMessage({ type: "ping", ts: Date.now() } as import("./protocol.js").ServerPingMessage);
  }

  /** Send pong */
  sendPong(ts?: number): void {
    this.sendServerMessage({ type: "pong", ts });
  }

  /** Close the connection */
  close(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeatTimer);

    if (this.currentGameId) {
      void this.cleanupGamePresence();
    }

    this.deps.close(code, reason);
    this.socket.close(code, reason);
    logger.debug({ userId: this.deps.userId, code, reason }, "WebSocket connection closed");
  }

  /** Clean up presence tracking */
  private async cleanupGamePresence(): Promise<void> {
    if (!this.currentGameId) return;
    try {
      await this.deps.redis.del(RedisKeys.presence(this.deps.userId, this.currentGameId));
      await this.deps.redis.srem(RedisKeys.gamePlayers(this.currentGameId), this.deps.userId);
    } catch (error) {
      logger.warn({ userId: this.deps.userId, gameId: this.currentGameId, err: error }, "Failed to cleanup presence");
    }
  }

  /** Handle socket close */
  private onClose(code: number, reason: Buffer): void {
    if (!this.closed) {
      this.close(code, reason.toString());
    }
  }

  /** Handle socket error */
  private onError(error: Error): void {
    logger.error({ userId: this.deps.userId, err: error }, "WebSocket error");
    if (!this.closed) {
      this.close(1011, "internal_error");
    }
  }

  /** Global token bucket rate limiter */
  private consumeGlobalRateLimit(): boolean {
    const now = Date.now();
    const elapsed = now - this.globalRateLimitLastRefill;

    // Refill tokens based on elapsed time
    if (elapsed >= GLOBAL_RATE_LIMIT_WINDOW_MS) {
      this.globalRateLimitTokens = GLOBAL_RATE_LIMIT_MAX;
      this.globalRateLimitLastRefill = now;
    }

    if (this.globalRateLimitTokens <= 0) {
      return false;
    }

    this.globalRateLimitTokens -= 1;
    return true;
  }

  /** Per-action token bucket rate limiter */
  private consumeActionRateLimit(actionType: string): boolean {
    const limitConfig = ACTION_RATE_LIMITS[actionType];
    if (!limitConfig) {
      // No specific limit configured for this action - allow
      return true;
    }

    const now = Date.now();
    let state = this.actionRateLimits.get(actionType);

    if (!state) {
      state = { tokens: limitConfig.max, lastRefill: now };
      this.actionRateLimits.set(actionType, state);
    }

    const elapsed = now - state.lastRefill;

    // Refill tokens based on elapsed time
    if (elapsed >= limitConfig.windowMs) {
      state.tokens = limitConfig.max;
      state.lastRefill = now;
    }

    if (state.tokens <= 0) {
      return false;
    }

    state.tokens -= 1;
    return true;
  }

  /** Get current game ID */
  getCurrentGameId(): string | null {
    return this.currentGameId;
  }

  /** Check if authenticated */
  isAuthenticated(): boolean {
    return this.authenticated;
  }

  /** Get user ID */
  getUserId(): string {
    return this.deps.userId;
  }

  /** Get username */
  getUsername(): string {
    return this.deps.username;
  }
}