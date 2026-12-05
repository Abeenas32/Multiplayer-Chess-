/**
 * Connection Registry - Maps userId to active WebSocket Connection.
 * Ensures single active socket per user per game.
 */
import type { Connection } from "./connection.js";
import { createLogger } from "../lib/logger.js";
import type { ServerMessage } from "./protocol.js";

const logger = createLogger({ level: "info" });

export class ConnectionRegistry {
  private readonly connections = new Map<string, Connection>();

  /** Register a new connection for a user */
  register(connection: Connection): void {
    const userId = connection.getUserId();
    const existing = this.connections.get(userId);

    if (existing) {
      logger.warn({ userId, existingGame: existing.getCurrentGameId() }, "Replacing existing connection for user");
      existing.close(1000, "replaced_by_new_connection");
    }

    this.connections.set(userId, connection);
    logger.debug({ userId }, "Connection registered");
  }

  /** Unregister a connection */
  unregister(userId: string): void {
    this.connections.delete(userId);
    logger.debug({ userId }, "Connection unregistered");
  }

  /** Get connection by user ID */
  get(userId: string): Connection | undefined {
    return this.connections.get(userId);
  }

  /** Check if user is connected */
  has(userId: string): boolean {
    return this.connections.has(userId);
  }

  /** Get all connections for a game (for broadcasting) */
  getByGameId(gameId: string): Connection[] {
    const result: Connection[] = [];
    for (const conn of this.connections.values()) {
      if (conn.getCurrentGameId() === gameId) {
        result.push(conn);
      }
    }
    return result;
  }

  /** Broadcast a message to all connections in a game */
  broadcastToGame(gameId: string, message: ServerMessage): void {
    const connections = this.getByGameId(gameId);
    if (connections.length === 0) return;

    for (const conn of connections) {
      try {
        conn.sendServerMessage(message);
      } catch (error) {
        logger.warn({ gameId, userId: conn.getUserId(), err: error }, "Failed to broadcast to connection");
      }
    }
  }

  /** Get connection count */
  size(): number {
    return this.connections.size;
  }

  /** Get all user IDs */
  getAllUserIds(): string[] {
    return Array.from(this.connections.keys());
  }

  /** Broadcast message to all connected users */
  broadcastAll(message: ServerMessage): void {
    for (const conn of this.connections.values()) {
      try {
        conn.sendServerMessage(message);
      } catch (error) {
        logger.warn({ userId: conn.getUserId(), err: error }, "Failed to broadcast to connection");
      }
    }
  }

  /** Cleanup all connections (shutdown) */
  closeAll(): void {
    for (const conn of this.connections.values()) {
      conn.close(1001, "server_shutdown");
    }
    this.connections.clear();
  }
}