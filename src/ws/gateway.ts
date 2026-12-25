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
import { getUserById } from "../db/repos/userRepo.js";
import { gameService } from "../services/gameService.js";

const logger = createLogger();

/** How long clients get to answer the close frame during shutdown */
const SHUTDOWN_CLOSE_MS = 2_000;

/** Maximum WebSocket message size (16 KB) */
export const WS_MAX_PAYLOAD = 16 * 1024;

interface WsUser {
  userId: string;
  username: string;
}

interface RequestWithUser extends IncomingMessage {
  wsUser?: WsUser;
  /** A page that only wants to be online, while the user is connected elsewhere */
  standDown?: boolean;
}

export interface GatewayDeps {
  redis: Redis;
  connectionRegistry: ConnectionRegistry;
  handleClientMessage: (connection: Connection, message: ClientMessage) => Promise<void>;
  /** Lets other instances close an older socket of the same user */
  onUserConnected: (userId: string) => void;
  /** Whether they have a socket on any instance */
  isOnline: (userId: string) => Promise<boolean>;
  /** Their last socket here closed */
  onUserDisconnected: (userId: string) => void;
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
    if (this.allowedOrigins.length > 0 && !this.allowedOrigins.includes("*")) {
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
      .then(async (payload) => {
        if (payload) {
          const user = await getUserById(payload.userId);
          if (!user) {
            callback(false);
            return;
          }
          typedReq.wsUser = { userId: user.id, username: user.username };
          typedReq.standDown =
            url.searchParams.has("background") &&
            (this.deps.connectionRegistry.has(user.id) || (await this.deps.isOnline(user.id)));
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

    // Replacing the other socket could pause a live game. Say so in a message:
    // some proxies swallow close frames.
    if (typedReq.standDown) {
      const refusal: ServerMessage = {
        type: "error",
        code: "connected_elsewhere",
        message: "Already connected in another tab or device",
      };
      socket.on("error", () => {});
      socket.send(JSON.stringify(refusal));
      socket.close(1000, "connected_elsewhere");
      return;
    }

    const username = user.username;
    const registry = this.deps.connectionRegistry;

    const connection: Connection = new Connection(socket, {
      redis: this.deps.redis,
      userId,
      username,
      send: (message: ClientMessage) => this.deps.handleClientMessage(connection, message),
      onClose: (conn) => {
        const gameId = conn.getCurrentGameId();
        registry.unregister(conn);
        if (!conn.wasReplaced() && !registry.has(userId)) this.deps.onUserDisconnected(userId);
        // A replacement socket for the same user will re-join; only mark
        // the player as gone if no other socket of theirs took over.
        if (gameId && !conn.wasReplaced() && !registry.has(userId)) {
          void gameService.handlePlayerDisconnected(userId, gameId).catch((error: unknown) => {
            logger.warn({ userId, gameId, err: error }, "Failed to record disconnect");
          });
        }
      },
      onGameChange: (conn, previousGameId) => registry.moveToGame(conn, previousGameId),
    });

    registry.register(connection);
    this.deps.onUserConnected(userId);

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
    // wss.close() waits for every client, and a sleeping phone never answers
    const force = setTimeout(() => {
      for (const client of this.wss.clients) client.terminate();
    }, SHUTDOWN_CLOSE_MS);
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    clearTimeout(force);
    logger.info("WebSocket gateway shutdown complete");
  }
}

/**
 * Create and attach WebSocket gateway to HTTP server
 */
export function createGateway(httpServer: HttpServer, deps: GatewayDeps): Gateway {
  return new Gateway(httpServer, deps);
}