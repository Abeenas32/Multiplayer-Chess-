/**
 * WebSocket Connection wrapper with rate limiting, backpressure handling,
 * heartbeat, and message parsing/serialization.
 */
import { WebSocket } from "ws";
import { createLogger } from "../lib/logger.js";
import type { ClientMessage, ServerMessage, ClientAuthMessage } from "./protocol.js";
import { parseClientMessage, serializeServerMessage } from "./protocol.js";
import type { Redis } from "ioredis";
import { getRateLimiter, wsGlobalLimiter, wsActionLimiters } from "../lib/rateLimiter.js";
import { trackWsRateLimitHit } from "../lib/audit.js";
import { decWsConnections, incWsConnections, trackWsMessage } from "../http/plugins/metrics.js";

const logger = createLogger();

/** Maximum WebSocket message size (16 KB) */
export const WS_MAX_PAYLOAD = 16 * 1024;

/** Backpressure threshold: drop slow consumers whose send buffer exceeds this */
const BACKPRESSURE_THRESHOLD = 1024 * 1024; // 1 MB

/** Protocol-level ping interval; a socket that misses one pong is terminated */
const HEARTBEAT_INTERVAL_MS = 20_000;

type ClientMessageHandler = (message: ClientMessage) => Promise<void>;

export interface ConnectionDeps {
  redis: Redis;
  userId: string;
  username: string;
  send: ClientMessageHandler;
  /** Called once when the connection closes (registry cleanup, presence) */
  onClose: (connection: Connection) => void;
  /** Called when the connection is attached to a game (registry index) */
  onGameChange: (connection: Connection, previousGameId: string | null) => void;
}

export class Connection {
  private readonly socket: WebSocket;
  private readonly deps: ConnectionDeps;
  private authenticated = false;
  private currentGameId: string | null = null;
  private readonly heartbeatTimer: NodeJS.Timeout;
  private alive = true;
  private closed = false;
  private replaced = false;

  constructor(socket: WebSocket, deps: ConnectionDeps) {
    this.socket = socket;
    this.deps = deps;

    this.socket.binaryType = "nodebuffer";
    this.socket.on("message", (data: Buffer) => {
      void this.onMessage(data);
    });
    this.socket.on("pong", () => {
      this.alive = true;
    });
    this.socket.on("close", (code: number, reason: Buffer) => this.onClose(code, reason));
    this.socket.on("error", (error: Error) => this.onError(error));

    // Browsers answer protocol pings automatically; no client code needed
    this.heartbeatTimer = setInterval(() => this.heartbeat(), HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref();

    incWsConnections();
  }

  private heartbeat(): void {
    if (this.closed) return;
    if (!this.alive) {
      logger.info({ userId: this.deps.userId }, "Heartbeat missed, terminating socket");
      this.terminate("heartbeat_timeout");
      return;
    }
    this.alive = false;
    this.socket.ping();
  }

  private async onMessage(rawData: Buffer): Promise<void> {
    if (this.closed) return;
    this.alive = true;

    const rateLimiter = getRateLimiter();
    const userId = this.deps.userId;

    const globalResult = await rateLimiter.consume(`user:${userId}`, wsGlobalLimiter);
    if (!globalResult.allowed) {
      logger.warn({ userId }, "Global rate limit exceeded, closing connection");
      trackWsRateLimitHit(userId);
      this.close(1008, "rate_limit_exceeded");
      return;
    }

    let message: ClientMessage;
    try {
      message = parseClientMessage(JSON.parse(rawData.toString("utf8")));
    } catch (error) {
      logger.warn({ userId, err: error }, "Invalid message format");
      this.sendError("malformed_message", "Invalid message format");
      return;
    }
    trackWsMessage("received", message.type, rawData.length);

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

    await this.handleMessage(message);
  }

  private async handleMessage(message: ClientMessage): Promise<void> {
    // Token is verified at upgrade; the auth message is a handshake
    if (!this.authenticated && message.type !== "auth") {
      this.sendError("not_authenticated", "First message must be auth");
      this.close(1008, "not_authenticated");
      return;
    }

    switch (message.type) {
      case "auth":
        if (this.authenticated) {
          this.sendError("already_authenticated", "Already authenticated");
          return;
        }
        this.handleAuth(message);
        break;

      case "queue.join":
      case "queue.leave":
      case "game.join":
        await this.deps.send(message);
        break;

      case "game.move":
      case "game.resign":
      case "game.draw.offer":
      case "game.draw.accept":
      case "game.draw.decline":
        if (this.currentGameId !== message.gameId) {
          this.sendError("not_in_game", "Join the game before sending game commands");
          return;
        }
        await this.deps.send(message);
        break;

      case "ping":
        this.sendPong(message.ts);
        break;
    }
  }

  private handleAuth(_message: ClientAuthMessage): void {
    this.authenticated = true;
    this.sendServerMessage({
      type: "auth.ok",
      userId: this.deps.userId,
      username: this.deps.username,
    });
  }

  /** Attach this socket to a game after the service verified participation */
  setCurrentGameId(gameId: string): void {
    if (this.currentGameId === gameId) return;
    const previous = this.currentGameId;
    this.currentGameId = gameId;
    this.deps.onGameChange(this, previous);
  }

  sendServerMessage(message: ServerMessage): void {
    this.sendRaw(serializeServerMessage(message), message.type);
  }

  /** Send an already-serialized message (broadcasts serialize once) */
  sendRaw(data: string, type = "raw"): void {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > BACKPRESSURE_THRESHOLD) {
      logger.warn({ userId: this.deps.userId, buffered: this.socket.bufferedAmount }, "Slow consumer, disconnecting");
      this.terminate("backpressure");
      return;
    }
    this.socket.send(data);
    trackWsMessage("sent", type, data.length);
  }

  sendError(code: string, message: string): void {
    this.sendServerMessage({ type: "error", code, message });
  }

  sendPong(ts?: number): void {
    this.sendServerMessage({ type: "pong", ts });
  }

  /** Graceful close (close frame) */
  close(code: number, reason: string): void {
    if (this.markClosed(code, reason)) this.socket.close(code, reason);
  }

  /** Close because the same user opened a newer socket, here or elsewhere */
  closeReplaced(): void {
    this.replaced = true;
    // Some proxies (Render's) swallow close frames, and a client that misses this
    // one would reconnect and take the game back. Ordinary messages get through.
    this.sendError("replaced_by_new_connection", "Connected from another tab or device");
    this.close(4000, "replaced_by_new_connection");
  }

  wasReplaced(): boolean {
    return this.replaced;
  }

  /** Immediate close for dead or slow sockets */
  private terminate(reason: string): void {
    if (this.markClosed(1006, reason)) this.socket.terminate();
  }

  private markClosed(code: number, reason: string): boolean {
    if (this.closed) return false;
    this.closed = true;
    clearInterval(this.heartbeatTimer);
    decWsConnections(code, reason);
    this.deps.onClose(this);
    logger.debug({ userId: this.deps.userId, code, reason }, "WebSocket connection closed");
    return true;
  }

  private onClose(code: number, reason: Buffer): void {
    this.markClosed(code, reason.toString());
  }

  private onError(error: Error): void {
    logger.warn({ userId: this.deps.userId, err: error }, "WebSocket error");
    this.terminate("socket_error");
  }

  getCurrentGameId(): string | null {
    return this.currentGameId;
  }

  isAuthenticated(): boolean {
    return this.authenticated;
  }

  getUserId(): string {
    return this.deps.userId;
  }

  getUsername(): string {
    return this.deps.username;
  }
}
