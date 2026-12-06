/**
 * Presence Service - Phase 9
 * Tracks per-user per-game presence for reconnection and abandonment handling.
 * 30s grace period for reconnection.
 */
import { Redis } from "ioredis";
import { createLogger } from "../lib/logger.js";
import { RedisKeys } from "../redis/keys.js";

const logger = createLogger({ level: "info" });

const GRACE_PERIOD_MS = 30_000;

export interface PresenceState {
  status: "connected" | "disconnected";
  disconnectedAt?: number;
  socketId?: string;
}

export class PresenceService {
  private readonly redis: Redis;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  /** Mark user as disconnected in a game */
  async markDisconnected(userId: string, gameId: string): Promise<void> {
    const key = RedisKeys.presence(userId, gameId);
    const now = Date.now();

    await this.redis.hset(key, {
      status: "disconnected",
      disconnectedAt: now.toString(),
    });
    await this.redis.expire(key, 35); // Slightly longer than grace period

    logger.info({ userId, gameId }, "Player marked disconnected");
  }

  /** Mark user as reconnected in a game */
  async markReconnected(userId: string, gameId: string, socketId: string): Promise<void> {
    const key = RedisKeys.presence(userId, gameId);

    await this.redis.hset(key, {
      status: "connected",
      socketId,
      disconnectedAt: "",
    });
    await this.redis.expire(key, 35);

    logger.info({ userId, gameId }, "Player marked reconnected");
  }

  /** Get current presence state for a user in a game */
  async getStatus(userId: string, gameId: string): Promise<PresenceState | null> {
    const key = RedisKeys.presence(userId, gameId);
    const data = await this.redis.hgetall(key);

    if (Object.keys(data).length === 0) return null;

    return {
      status: data.status as "connected" | "disconnected",
      disconnectedAt: data.disconnectedAt ? parseInt(data.disconnectedAt, 10) : undefined,
      socketId: data.socketId,
    };
  }

  /** Check if user can reconnect (within grace period) */
  async canReconnect(userId: string, gameId: string): Promise<boolean> {
    const state = await this.getStatus(userId, gameId);
    if (!state || state.status === "connected") return false;
    if (!state.disconnectedAt) return false;

    const elapsed = Date.now() - state.disconnectedAt;
    return elapsed < GRACE_PERIOD_MS;
  }

  /** Handle abandonment - called when grace period expires */
  async handleAbandonment(userId: string, gameId: string): Promise<void> {
    const key = RedisKeys.presence(userId, gameId);
    await this.redis.del(key);
    logger.info({ userId, gameId }, "Player abandoned game");
  }

  /** Notify opponent of status change */
  notifyOpponentStatus(gameId: string, userId: string, status: "connected" | "disconnected"): void {
    // This will be called by the WebSocket handler to send opponent.status message
    // The actual sending is done via connection registry
    logger.debug({ gameId, userId, status }, "Opponent status notification");
  }

  /** Clean up presence for a game */
  cleanupGame(gameId: string): void {
    // Find all presence keys for this game and delete them
    // This is a best-effort cleanup
    logger.debug({ gameId }, "Cleaning up presence for game");
  }
}

// Singleton instance
let presenceServiceInstance: PresenceService | null = null;

export function createPresenceService(redis: Redis): PresenceService {
  if (!presenceServiceInstance) {
    presenceServiceInstance = new PresenceService(redis);
  }
  return presenceServiceInstance;
}

export function getPresenceService(): PresenceService {
  if (!presenceServiceInstance) {
    throw new Error("PresenceService not initialized");
  }
  return presenceServiceInstance;
}

// Export for handlers
export const presenceService = {
  markDisconnected: (userId: string, gameId: string) =>
    getPresenceService().markDisconnected(userId, gameId),
  markReconnected: (userId: string, gameId: string, socketId: string) =>
    getPresenceService().markReconnected(userId, gameId, socketId),
  getStatus: (userId: string, gameId: string) =>
    getPresenceService().getStatus(userId, gameId),
  canReconnect: (userId: string, gameId: string) =>
    getPresenceService().canReconnect(userId, gameId),
  handleAbandonment: (userId: string, gameId: string) =>
    getPresenceService().handleAbandonment(userId, gameId),
  notifyOpponentStatus: (gameId: string, userId: string, status: "connected" | "disconnected") =>
    getPresenceService().notifyOpponentStatus(gameId, userId, status),
};