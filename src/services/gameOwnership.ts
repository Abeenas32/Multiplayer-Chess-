/**
 * Game Ownership Service - Distributed lock for single-writer-per-game across instances.
 * Uses Redis SET with TTL for ownership claims, renewed periodically.
 * TTL: 30 seconds (OWNERSHIP_TTL_SECONDS), renewed every 10 seconds.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";
import { createLogger } from "../lib/logger.js";
import { RedisKeys, OWNERSHIP_TTL_SECONDS } from "../redis/keys.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(dirname(__filename)); // src/

const logger = createLogger({ level: "info" });

function dirname(path: string): string {
  return path.split("/").slice(0, -1).join("/");
}

export interface GameOwnershipDeps {
  redis: Redis;
  instanceId: string;
}

export class GameOwnership {
  private readonly redis: Redis;
  private readonly instanceId: string;
  private readonly claimOwnershipSha: string;
  private readonly renewOwnershipSha: string;
  private readonly renewIntervals = new Map<string, NodeJS.Timeout>();
  private readonly RENEW_INTERVAL_MS = 10_000; // Renew every 10s (TTL is 30s)

  constructor(deps: GameOwnershipDeps) {
    this.redis = deps.redis;
    this.instanceId = deps.instanceId;

    // Load Lua scripts
    const claimLua = readFileSync(join(__dirname, "redis/lua/claimOwnership.lua"), "utf8");
    const renewLua = readFileSync(join(__dirname, "redis/lua/renewOwnership.lua"), "utf8");

    this.claimOwnershipSha = this.redis.script("LOAD", claimLua) as unknown as string;
    this.renewOwnershipSha = this.redis.script("LOAD", renewLua) as unknown as string;
  }

  /**
   * Claim ownership of a game.
   * Returns true if this instance now owns the game (either newly claimed or already owned).
   * Returns false if another instance owns the game.
   */
  async claim(gameId: string): Promise<boolean> {
    const key = RedisKeys.gameOwner(gameId);
    try {
      const result = await this.redis.evalsha(
        this.claimOwnershipSha,
        1,
        key,
        this.instanceId,
        OWNERSHIP_TTL_SECONDS.toString()
      ) as number;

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
   * Returns true if renewal succeeded, false if we lost ownership.
   */
  async renew(gameId: string): Promise<boolean> {
    const key = RedisKeys.gameOwner(gameId);
    try {
      const result = await this.redis.evalsha(
        this.renewOwnershipSha,
        1,
        key,
        this.instanceId,
        OWNERSHIP_TTL_SECONDS.toString()
      ) as number;

      return result === 1;
    } catch (error) {
      logger.error({ gameId, instanceId: this.instanceId, err: error }, "Failed to renew game ownership");
      return false;
    }
  }

  /**
   * Release ownership of a game (only if we own it).
   */
  async release(gameId: string): Promise<void> {
    const key = RedisKeys.gameOwner(gameId);
    try {
      // Use Lua to ensure atomic check-and-delete
      const lua = `
        if redis.call('GET', KEYS[1]) == ARGV[1] then
          return redis.call('DEL', KEYS[1])
        else
          return 0
        end
      `;
      await this.redis.eval(lua, 1, key, this.instanceId);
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

  /**
   * Start automatic renewal for a game.
   * Should be called after successfully claiming ownership.
   */
  startRenewal(gameId: string): void {
    if (this.renewIntervals.has(gameId)) return;

    const interval = setInterval(() => {
      void this.renew(gameId).then((success) => {
        if (!success) {
          logger.warn({ gameId, instanceId: this.instanceId }, "Lost game ownership during renewal");
          this.stopRenewal(gameId);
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
    const pattern = "game:owner:*";

    try {
      // Use SCAN to find all ownership keys
      let cursor = "0";
      do {
        const [newCursor, keys] = await this.redis.scan(cursor, "MATCH", pattern, "COUNT", 100);
        cursor = newCursor;

        for (const key of keys) {
          const gameId = key.replace("game:owner:", "");

          // Check if key has TTL (expired locks won't have TTL or will be gone)
          const ttl = await this.redis.ttl(key);

          // If TTL is -2 (key doesn't exist) or -1 (no expiry), try to claim
          // Actually, if TTL is -1 it means no expiry set - treat as orphaned
          // If TTL > 0, it's still owned
          if (ttl <= 0) {
            const claimed = await this.claim(gameId);
            if (claimed) {
              recovered.push(gameId);
              this.startRenewal(gameId);
              logger.info({ gameId, instanceId: this.instanceId }, "Recovered orphaned game");

              // Re-subscribe to pub/sub channels
              if (onRecovered) {
                await onRecovered(gameId);
              }
            }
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
    const owned: string[] = [];
    const pattern = "game:owner:*";

    try {
      let cursor = "0";
      do {
        const [newCursor, keys] = await this.redis.scan(cursor, "MATCH", pattern, "COUNT", 100);
        cursor = newCursor;

        for (const key of keys) {
          const owner = await this.redis.get(key);
          if (owner === this.instanceId) {
            owned.push(key.replace("game:owner:", ""));
          }
        }
      } while (cursor !== "0");
    } catch (error) {
      logger.error({ err: error }, "Failed to get owned games");
    }

    return owned;
  }

  /**
   * Shutdown - stop all renewals and release all owned games.
   */
  async shutdown(): Promise<void> {
    // Stop all renewal intervals
    for (const [gameId, interval] of this.renewIntervals) {
      clearInterval(interval);
      logger.debug({ gameId }, "Stopped renewal on shutdown");
    }
    this.renewIntervals.clear();

    // Release all owned games
    const ownedGames = await this.getOwnedGames();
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