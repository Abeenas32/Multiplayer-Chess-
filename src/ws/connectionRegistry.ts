/**
 * Connection Registry - Maps userId to its active WebSocket Connection
 * (one socket per user) and indexes connections by game for O(1) broadcast.
 */
import type { Connection } from "./connection.js";
import { createLogger } from "../lib/logger.js";
import type { ServerMessage } from "./protocol.js";
import { serializeServerMessage } from "./protocol.js";

const logger = createLogger();

export class ConnectionRegistry {
  private readonly connections = new Map<string, Connection>();
  private readonly byGame = new Map<string, Set<Connection>>();

  /** Register a new connection; an older socket for the same user is replaced */
  register(connection: Connection): void {
    const userId = connection.getUserId();
    const existing = this.connections.get(userId);
    this.connections.set(userId, connection);
    if (existing && existing !== connection) {
      logger.info({ userId }, "Replacing existing connection for user");
      existing.close(4000, "replaced_by_new_connection");
    }
  }

  /** Remove a connection (no-op if a newer one already replaced it) */
  unregister(connection: Connection): void {
    const userId = connection.getUserId();
    if (this.connections.get(userId) === connection) {
      this.connections.delete(userId);
    }
    const gameId = connection.getCurrentGameId();
    if (gameId) this.removeFromGame(connection, gameId);
  }

  /** Keep the game index in sync when a connection joins a game */
  moveToGame(connection: Connection, previousGameId: string | null): void {
    if (previousGameId) this.removeFromGame(connection, previousGameId);
    const gameId = connection.getCurrentGameId();
    if (!gameId) return;
    let set = this.byGame.get(gameId);
    if (!set) {
      set = new Set();
      this.byGame.set(gameId, set);
    }
    set.add(connection);
  }

  private removeFromGame(connection: Connection, gameId: string): void {
    const set = this.byGame.get(gameId);
    if (!set) return;
    set.delete(connection);
    if (set.size === 0) this.byGame.delete(gameId);
  }

  get(userId: string): Connection | undefined {
    return this.connections.get(userId);
  }

  has(userId: string): boolean {
    return this.connections.has(userId);
  }

  getByGameId(gameId: string): Connection[] {
    return Array.from(this.byGame.get(gameId) ?? []);
  }

  /** Broadcast to everyone in a game; the message is serialized once */
  broadcastToGame(gameId: string, message: ServerMessage): void {
    const set = this.byGame.get(gameId);
    if (!set || set.size === 0) return;
    const data = serializeServerMessage(message);
    for (const conn of set) conn.sendRaw(data, message.type);
  }

  size(): number {
    return this.connections.size;
  }

  getAllUserIds(): string[] {
    return Array.from(this.connections.keys());
  }

  broadcastAll(message: ServerMessage): void {
    const data = serializeServerMessage(message);
    for (const conn of this.connections.values()) conn.sendRaw(data, message.type);
  }

  /** Close every socket (shutdown) */
  closeAll(): void {
    for (const conn of Array.from(this.connections.values())) {
      conn.close(1001, "server_shutdown");
    }
    this.connections.clear();
    this.byGame.clear();
  }
}
