/**
 * Abandonment Worker - Phase 9
 * Polls every 5s for expired grace periods, handles abandonment via GameActor.
 */
import type { Redis } from "ioredis";
import { getGameOwnership } from "../services/gameOwnership.js";
import { createLogger } from "../lib/logger.js";
import { getGameActor } from "../services/gameActor.js";
import { getGameService } from "../services/gameService.js";

const logger = createLogger();

const POLL_INTERVAL_MS = 5_000;
const GRACE_PERIOD_MS = 30_000;

export class AbandonmentWorker {
  private readonly redis: Redis;
  private intervalId: NodeJS.Timeout | null = null;
  private running = false;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  start(): void {
    if (this.running) return;
    this.running = true;

    this.intervalId = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    this.intervalId.unref();

    logger.info({ intervalMs: POLL_INTERVAL_MS }, "Abandonment worker started");
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    logger.info("Abandonment worker stopped");
  }

  private async poll(): Promise<void> {
    if (!this.running) return;

    try {
      const cutoffTime = Date.now() - GRACE_PERIOD_MS;

      // Scan for presence keys with status=disconnected and disconnectedAt < cutoff
      // Use SCAN to avoid blocking
      let cursor = "0";
      const abandonedKeys: string[] = [];

      do {
        const [newCursor, keys] = await this.redis.scan(
          cursor,
          "MATCH",
          "presence:*:*",
          "COUNT",
          100,
        );
        cursor = newCursor;

        if (keys.length === 0) continue;
        // One round trip per SCAN page instead of one per key
        const pipeline = this.redis.pipeline();
        for (const key of keys) pipeline.hmget(key, "status", "disconnectedAt");
        const replies = (await pipeline.exec()) ?? [];

        for (let i = 0; i < keys.length; i++) {
          const key = keys[i]!;
          const [status, disconnectedAtStr] = (replies[i]?.[1] as (string | null)[] | undefined) ?? [];

          if (status === "disconnected" && disconnectedAtStr) {
            const disconnectedAt = parseInt(disconnectedAtStr, 10);
            if (disconnectedAt < cutoffTime) {
              abandonedKeys.push(key);
            }
          }
        }
      } while (cursor !== "0");

      if (abandonedKeys.length === 0) return;

      logger.info({ count: abandonedKeys.length }, "Processing abandonments");

      const ownership = getGameOwnership();
      for (const key of abandonedKeys) {
        // Key format: presence:{userId}:{gameId}
        const parts = key.split(":");
        if (parts.length !== 3) continue;
        const userId = parts[1];
        const gameId = parts[2];
        if (!userId || !gameId) continue;

        // Only the owner ends the game; other instances leave the key alone
        if (!ownership.isOwnedLocally(gameId)) continue;

        try {
          await getGameActor().enqueue(gameId, () => getGameService().handleAbandonment(gameId, userId));
        } catch (error) {
          logger.error({ gameId, userId, err: error }, "Failed to handle abandonment");
        }
      }
    } catch (error) {
      logger.error({ err: error }, "Abandonment worker poll error");
    }
  }
}

// Singleton instance
let abandonmentWorkerInstance: AbandonmentWorker | null = null;

export function createAbandonmentWorker(redis: Redis): AbandonmentWorker {
  if (!abandonmentWorkerInstance) {
    abandonmentWorkerInstance = new AbandonmentWorker(redis);
  }
  return abandonmentWorkerInstance;
}

export function getAbandonmentWorker(): AbandonmentWorker {
  if (!abandonmentWorkerInstance) {
    throw new Error("AbandonmentWorker not initialized");
  }
  return abandonmentWorkerInstance;
}