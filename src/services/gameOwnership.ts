/**
 * Game Ownership Service - Distributed lock for single-writer-per-game across instances.
 * Uses Redis SET with TTL for ownership claims, renewed periodically.
 * TTL: 30 seconds (OWNERSHIP_TTL_SECONDS), renewed every 10 seconds.
 */
import type { Redis } from "ioredis";
import { createLogger } from "../lib/logger.js";
import { RedisKeys, OWNERSHIP_TTL_SECONDS } from "../redis/keys.js";
import { runScript } from "../redis/scripts.js";

const logger = createLogger();

export interface GameOwnershipDeps {
  redis: Redis;
  instanceId: string;
}

export class GameOwnership {
  private readonly redis: Redis;
  private readonly instanceId: string;
  private readonly renewIntervals = new Map<string, NodeJS.Timeout>();
  private lostHandler: ((gameId: string) => void) | null = null;
  private readonly RENEW_INTERVAL_MS = 10_000; // Renew every 10s (TTL is 30s)

  constructor(deps: GameOwnershipDeps) {
    this.redis = deps.redis;
    this.instanceId = deps.instanceId;
  }

  /**
   * Claim ownership of a game.
   * Returns true if this instance now owns the game (either newly claimed or already owned).
   * Returns false if another instance owns the game.
   */
  async claim(gameId: string): Promise<boolean> {
    const key = RedisKeys.gameOwner(gameId);
    try {
      const result = await runScript<number>(this.redis, "claimOwnership", [key], [
        this.instanceId,
        OWNERSHIP_TTL_SECONDS,
      ]);

      const success = result === 1;
      if (success) {
        logger.debug({ gameId, instanceId: this.instanceId }, "Game ownership claimed");
      } else {
        logger.debug({ gameId, instanceId: this.instanceId }, "Game ownership claim failed - owned by another instance");
      }
      return success;
    } catch (error) {
      logger.error({ gameId, instanceId: this.instanceId, err: error }, "Failed to claim game ownership");
      return false;
    }
  }

  /**
   * Renew ownership of a game (must be called periodically by owner).
   * Returns true if renewal succeeded, false if we lost ownership, and null if
   * Redis couldn't say. The next renewal will tell; commands check the lock anyway.
   */
  async renew(gameId: string): Promise<boolean | null> {
    const key = RedisKeys.gameOwner(gameId);
    try {
      const result = await runScript<number>(this.redis, "renewOwnership", [key], [
        this.instanceId,
        OWNERSHIP_TTL_SECONDS,
      ]);

      return result === 1;
    } catch (error) {
      logger.error({ gameId, instanceId: this.instanceId, err: error }, "Failed to renew game ownership");
      return null;
    }
  }

  /**
   * Release ownership of a game (only if we own it).
   */
  async release(gameId: string): Promise<void> {
    const key = RedisKeys.gameOwner(gameId);
    try {
      await runScript<number>(this.redis, "releaseOwnership", [key], [this.instanceId]);
      logger.debug({ gameId, instanceId: this.instanceId }, "Game ownership released");
    } catch (error) {
      logger.error({ gameId, instanceId: this.instanceId, err: error }, "Failed to release game ownership");
    }
  }

  /**
   * Check if this instance owns the game.
   */
  async isOwner(gameId: string): Promise<boolean> {
    const key = RedisKeys.gameOwner(gameId);
    try {
      const owner = await this.redis.get(key);
      return owner === this.instanceId;
    } catch (error) {
      logger.error({ gameId, instanceId: this.instanceId, err: error }, "Failed to check game ownership");
      return false;
    }
  }

  /**
   * Cheap in-memory check: true while this instance is renewing the lock.
   * Used to decide whether a command can skip the pub/sub round trip.
   */
  isOwnedLocally(gameId: string): boolean {
    return this.renewIntervals.has(gameId);
  }

  /**
   * Get the current owner instance ID.
   */
  async getOwner(gameId: string): Promise<string | null> {
    const key = RedisKeys.gameOwner(gameId);
    try {
      return await this.redis.get(key);
    } catch (error) {
      logger.error({ gameId, instanceId: this.instanceId, err: error }, "Failed to get game owner");
      return null;
    }
  }

  /** Called when another instance may own the game now, so local state is stale. */
  onLost(handler: (gameId: string) => void): void {
    this.lostHandler = handler;
  }

  /**
   * Start automatic renewal for a game.
   * Should be called after successfully claiming ownership.
   */
  startRenewal(gameId: string): void {
    if (this.renewIntervals.has(gameId)) return;

    const interval = setInterval(() => {
      void this.renew(gameId).then((success) => {
        if (success === false) {
          logger.warn({ gameId, instanceId: this.instanceId }, "Lost game ownership during renewal");
          this.stopRenewal(gameId);
          this.lostHandler?.(gameId);
          // Game will be recovered by another instance
        }
      });
    }, this.RENEW_INTERVAL_MS);

    interval.unref(); // Don't prevent process exit
    this.renewIntervals.set(gameId, interval);
    logger.debug({ gameId, instanceId: this.instanceId }, "Started ownership renewal");
  }

  /**
   * Stop automatic renewal for a game.
   */
  stopRenewal(gameId: string): void {
    const interval = this.renewIntervals.get(gameId);
    if (interval) {
      clearInterval(interval);
      this.renewIntervals.delete(gameId);
      logger.debug({ gameId, instanceId: this.instanceId }, "Stopped ownership renewal");
    }
  }

  /**
   * Scan for orphaned games (games with expired ownership locks) and attempt to claim them.
   * Returns list of game IDs that were successfully claimed.
   * @param onRecovered Optional callback to re-subscribe to pub/sub channels for recovered games
   */
  async recoverOrphaned(onRecovered?: (gameId: string) => Promise<void>): Promise<string[]> {
    const recovered: string[] = [];
    const statePrefix = RedisKeys.gameState("");

    try {
      // An orphan is an active game whose state still exists but whose owner
      // lock has expired (the key is gone), so scan game state, not owner keys.
      let cursor = "0";
      do {
        const [newCursor, keys] = await this.redis.scan(cursor, "MATCH", `${statePrefix}*`, "COUNT", 100);
        cursor = newCursor;
        if (keys.length === 0) continue;

        const gameIds = keys.map((key) => key.slice(statePrefix.length));
        const pipeline = this.redis.pipeline();
        for (const gameId of gameIds) pipeline.exists(RedisKeys.gameOwner(gameId));
        const results = (await pipeline.exec()) ?? [];

        for (let i = 0; i < gameIds.length; i++) {
          const gameId = gameIds[i]!;
          const ownerExists = results[i]?.[1] === 1;
          if (ownerExists || this.renewIntervals.has(gameId)) continue;

          if (await this.claim(gameId)) {
            recovered.push(gameId);
            this.startRenewal(gameId);
            logger.info({ gameId, instanceId: this.instanceId }, "Recovered orphaned game");
            if (onRecovered) await onRecovered(gameId);
          }
        }
      } while (cursor !== "0");
    } catch (error) {
      logger.error({ err: error }, "Failed to recover orphaned games");
    }

    return recovered;
  }

  /**
   * Get all games currently owned by this instance.
   */
  async getOwnedGames(): Promise<string[]> {
    // Every game this instance owns has a renewal timer; no keyspace SCAN needed.
    return Promise.resolve(Array.from(this.renewIntervals.keys()));
  }

  /**
   * Shutdown - stop all renewals and release all owned games.
   */
  async shutdown(): Promise<void> {
    // Capture owned games before the timers (our local ownership index) are cleared
    const ownedGames = await this.getOwnedGames();

    // Stop all renewal intervals
    for (const [gameId, interval] of this.renewIntervals) {
      clearInterval(interval);
      logger.debug({ gameId }, "Stopped renewal on shutdown");
    }
    this.renewIntervals.clear();

    // Release all owned games
    for (const gameId of ownedGames) {
      await this.release(gameId);
    }

    logger.info({ instanceId: this.instanceId, releasedCount: ownedGames.length }, "GameOwnership shutdown complete");
  }
}

// Singleton instance
let gameOwnershipInstance: GameOwnership | null = null;

export function createGameOwnership(deps: GameOwnershipDeps): GameOwnership {
  if (!gameOwnershipInstance) {
    gameOwnershipInstance = new GameOwnership(deps);
  }
  return gameOwnershipInstance;
}

export function getGameOwnership(): GameOwnership {
  if (!gameOwnershipInstance) {
    throw new Error("GameOwnership not initialized");
  }
  return gameOwnershipInstance;
}