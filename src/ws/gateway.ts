/**
 * WebSocket Gateway - Handles HTTP upgrade, authentication, and connection lifecycle.
 */
import { WebSocketServer, WebSocket } from "ws";
import type { Server as HttpServer } from "http";
import { verifyAccessToken } from "../lib/crypto.js";
import { createLogger } from "../lib/logger.js";
import { loadEnv } from "../config/env.js";
import { Connection } from "./connection.js";
import { ConnectionRegistry } from "./connectionRegistry.js";
import type { ClientMessage } from "./protocol.js";
import type { ServerMessage } from "./protocol.js";
import type { Redis } from "ioredis";
import type { IncomingMessage } from "http";

const logger = createLogger({ level: "info" });

/** Maximum WebSocket message size (16 KB) */
export const WS_MAX_PAYLOAD = 16 * 1024;

interface WsUser {
  userId: string;
}

interface RequestWithUser extends IncomingMessage {
  wsUser?: WsUser;
}

export interface GatewayDeps {
  redis: Redis;
  connectionRegistry: ConnectionRegistry;
  handleClientMessage: (connection: Connection, message: ClientMessage) => Promise<void>;
}

export class Gateway {
  private readonly wss: WebSocketServer;
  private readonly deps: GatewayDeps;
  private readonly allowedOrigins: string[];

  constructor(httpServer: HttpServer, deps: GatewayDeps) {
    this.deps = deps;

    // Load allowed origins from environment
    const env = loadEnv();
    this.allowedOrigins = env.ALLOWED_ORIGINS
      ? env.ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter((o) => o.length > 0)
      : [];

    this.wss = new WebSocketServer({
      server: httpServer,
      path: "/ws",
      perMessageDeflate: false,
      maxPayload: WS_MAX_PAYLOAD,
      // Custom verifyClient for authentication during upgrade
      verifyClient: this.verifyClient.bind(this),
    });

    this.wss.on("connection", this.onConnection.bind(this));
    this.wss.on("error", (error: Error) => {
      logger.error({ err: error }, "WebSocket server error");
    });

    logger.info({ allowedOrigins: this.allowedOrigins }, "WebSocket gateway initialized on /ws");
  }

  /** Verify client during WebSocket upgrade - authenticate via access token */
  private verifyClient(info: { origin: string; req: IncomingMessage }, callback: (result: boolean) => void): void {
    const { req, origin } = info;
    const typedReq = req as RequestWithUser;

    // Validate origin against allowlist
    if (this.allowedOrigins.length > 0) {
      if (!origin) {
        logger.warn("WebSocket upgrade rejected: missing origin header");
        callback(false);
        return;
      }
      if (!this.allowedOrigins.includes(origin)) {
        logger.warn({ origin, allowed: this.allowedOrigins }, "WebSocket upgrade rejected: origin not allowed");
        callback(false);
        return;
      }
    } else if (origin) {
      logger.debug({ origin }, "WebSocket connection attempt (no origin allowlist configured)");
    }

    // Extract token from query string or Authorization header
    const url = new URL(req.url ?? "", `http://${req.headers.host}`);
    const token = url.searchParams.get("token") ?? req.headers.authorization?.replace("Bearer ", "");

    if (!token) {
      logger.warn({ url: req.url }, "WebSocket upgrade rejected: no token");
      callback(false);
      return;
    }

    // Verify token asynchronously
    verifyAccessToken(token)
      .then((payload) => {
        if (payload) {
          typedReq.wsUser = payload;
          callback(true);
        } else {
          logger.warn("WebSocket upgrade rejected: invalid token");
          callback(false);
        }
      })
      .catch((error) => {
        logger.warn({ err: error }, "WebSocket upgrade rejected: token verification failed");
        callback(false);
      });
  }

  /** Handle new WebSocket connection */
  private onConnection(socket: WebSocket, req: IncomingMessage): void {
    const typedReq = req as RequestWithUser;
    const user = typedReq.wsUser;

    if (!user) {
      logger.warn("WebSocket connection without user info, closing");
      socket.close(1008, "authentication_failed");
      return;
    }

    const { userId } = user;

    // Get username from Redis or use placeholder
    // In practice, we'd fetch from DB or cache
    const username = `user_${userId.slice(0, 8)}`;

    // Create connection wrapper
    const connection: Connection = new Connection(socket, {
      redis: this.deps.redis,
      userId,
      username,
      send: (message: ClientMessage) => this.deps.handleClientMessage(connection, message),
      close: (code, reason) => {
        this.deps.connectionRegistry.unregister(userId);
        socket.close(code, reason);
      },
    });

    // Register in connection registry
    this.deps.connectionRegistry.register(connection);

    logger.info({ userId, username }, "WebSocket connection established");
  }

  /** Broadcast a message to all connections in a game */
  broadcastToGame(gameId: string, message: ServerMessage): void {
    this.deps.connectionRegistry.broadcastToGame(gameId, message);
  }

  /** Get connection registry for external access */
  getConnectionRegistry(): ConnectionRegistry {
    return this.deps.connectionRegistry;
  }

  /** Close all connections and shutdown */
  async shutdown(): Promise<void> {
    this.deps.connectionRegistry.closeAll();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    logger.info("WebSocket gateway shutdown complete");
  }
}

/**
 * Create and attach WebSocket gateway to HTTP server
 */
export function createGateway(httpServer: HttpServer, deps: GatewayDeps): Gateway {
  return new Gateway(httpServer, deps);
}