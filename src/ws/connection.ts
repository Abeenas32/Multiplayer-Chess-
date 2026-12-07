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
import { getRateLimiter, wsGlobalLimiter, wsActionLimiters } from "../lib/rateLimiter.js";
import { trackWsRateLimitHit } from "../lib/audit.js";

const logger = createLogger({ level: "info" });

/** Maximum WebSocket message size (16 KB) */
export const WS_MAX_PAYLOAD = 16 * 1024;

/** Backpressure threshold: drop connection if bufferedAmount exceeds this */
const BACKPRESSURE_THRESHOLD = 1024 * 1024; // 1 MB

/** Callback type for forwarding client messages to handlers */
type ClientMessageHandler = (message: ClientMessage) => Promise<void>;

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
  private readonly heartbeatTimer: NodeJS.Timeout;
  private closed = false;

  constructor(socket: WebSocket, deps: ConnectionDeps) {
    this.socket = socket;
    this.deps = deps;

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

    const rateLimiter = getRateLimiter();
    const userId = this.deps.userId;

    // Check global rate limit
    const globalResult = await rateLimiter.consume(`user:${userId}`, wsGlobalLimiter);
    if (!globalResult.allowed) {
      logger.warn({ userId }, "Global rate limit exceeded, closing connection");
      trackWsRateLimitHit(userId);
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
      logger.warn({ userId, err: error }, "Invalid message format");
      this.sendError("malformed_message", "Invalid message format");
      return;
    }

    // Check backpressure before processing
    if (this.socket.bufferedAmount > BACKPRESSURE_THRESHOLD) {
      logger.warn({ userId, buffered: this.socket.bufferedAmount }, "Backpressure threshold exceeded");
      this.close(1009, "backpressure");
      return;
    }

    // Check per-action rate limit
    const actionConfig = wsActionLimiters[message.type];
    if (actionConfig) {
      const actionResult = await rateLimiter.consume(`user:${userId}:action:${message.type}`, actionConfig);
      if (!actionResult.allowed) {
        logger.warn({ userId, action: message.type }, "Action rate limit exceeded");
        trackWsRateLimitHit(userId);
        this.sendError("rate_limit_exceeded", `Too many ${message.type} requests`);
        return;
      }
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