/**
 * Timeout Worker - Single shared 250ms poller for game clock timeouts.
 * Polls Redis sorted set of flag deadlines, delegates to GameActor for timeout handling.
 * No per-game timers - authoritative server-side time management.
 * Only processes timeouts for games owned by this instance (horizontal scaling).
 */
import { Redis } from "ioredis";
import { createLogger } from "../lib/logger.js";
import { RedisKeys } from "../redis/keys.js";
import { getGameActor } from "../services/gameActor.js";
import { getGameService } from "../services/gameService.js";
import { getGameOwnership } from "../services/gameOwnership.js";

const logger = createLogger({ level: "info" });

const POLL_INTERVAL_MS = 250;
const BATCH_SIZE = 100;

export class TimeoutWorker {
  private readonly redis: Redis;
  private readonly ownership = getGameOwnership();
  private intervalId: NodeJS.Timeout | null = null;
  private running = false;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  /** Start the timeout worker polling loop */
  start(): void {
    if (this.running) return;
    this.running = true;

    this.intervalId = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    this.intervalId.unref(); // Don't prevent process exit

    logger.info({ intervalMs: POLL_INTERVAL_MS }, "Timeout worker started");
  }

  /** Stop the timeout worker */
  stop(): void {
    if (!this.running) return;
    this.running = false;

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    logger.info("Timeout worker stopped");
  }

  /** Poll for expired timeouts and process them (only for owned games) */
  private async poll(): Promise<void> {
    if (!this.running) return;

    try {
      const nowMs = Date.now();

      // Get games whose flag deadline has passed
      const expiredGameIds = await this.redis.zrangebyscore(
        RedisKeys.timeouts(),
        "-inf",
        nowMs.toString(),
        "LIMIT",
        0,
        BATCH_SIZE,
      );

      if (expiredGameIds.length === 0) return;

      logger.debug({ count: expiredGameIds.length }, "Processing timeouts");

      for (const gameId of expiredGameIds) {
        // Check if we own this game before processing
        const isOwner = await this.ownership.isOwner(gameId);

        if (!isOwner) {
          // Not our game - re-add to sorted set with small delay for owner to process
          await this.redis.zadd(RedisKeys.timeouts(), (nowMs + 1000).toString(), gameId);
          continue;
        }

        // Remove from sorted set first to avoid reprocessing
        await this.redis.zrem(RedisKeys.timeouts(), gameId);

        // Delegate to GameActor for authoritative timeout handling
        try {
          const gameActor = getGameActor();
          await gameActor.enqueue(gameId, async () => {
            const gameService = getGameService();
            await gameService.handleTimeout(gameId);
          });
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error));
          logger.error({ gameId, err }, "Failed to enqueue timeout handling");
          // Re-add to sorted set for retry if game still exists
          // The handleTimeout will reschedule if game is still active
        }
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error({ err }, "Timeout worker poll error");
    }
  }

  /** Schedule a game's timeout by adding to sorted set */
  async schedule(gameId: string, deadlineMs: number): Promise<void> {
    await this.redis.zadd(RedisKeys.timeouts(), deadlineMs.toString(), gameId);
  }

  /** Cancel a game's timeout by removing from sorted set */
  async cancel(gameId: string): Promise<void> {
    await this.redis.zrem(RedisKeys.timeouts(), gameId);
  }
}

// Singleton instance
let timeoutWorkerInstance: TimeoutWorker | null = null;

export function createTimeoutWorker(redis: Redis): TimeoutWorker {
  if (!timeoutWorkerInstance) {
    timeoutWorkerInstance = new TimeoutWorker(redis);
  }
  return timeoutWorkerInstance;
}

export function getTimeoutWorker(): TimeoutWorker {
  if (!timeoutWorkerInstance) {
    throw new Error("TimeoutWorker not initialized");
  }
  return timeoutWorkerInstance;
}