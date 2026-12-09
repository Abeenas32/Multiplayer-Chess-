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

const logger = createLogger();

const POLL_INTERVAL_MS = 250;
const BATCH_SIZE = 100;

export class TimeoutWorker {
  private readonly redis: Redis;
  private readonly ownership = getGameOwnership();
  private intervalId: NodeJS.Timeout | null = null;
  private running = false;
  private polling = false;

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
    // Skip a tick rather than overlap polls when Redis is slow
    if (!this.running || this.polling) return;
    this.polling = true;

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
        // Leave other instances' games alone; their owner (or whoever
        // recovers them) handles the flag. Never touch their deadline.
        if (!this.ownership.isOwnedLocally(gameId)) continue;

        // ZREM returning 0 means another poll already took this entry
        if ((await this.redis.zrem(RedisKeys.timeouts(), gameId)) === 0) continue;

        try {
          await getGameActor().enqueue(gameId, () => getGameService().handleTimeout(gameId));
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error));
          logger.error({ gameId, err }, "Timeout handling failed, retrying shortly");
          await this.redis.zadd(RedisKeys.timeouts(), (Date.now() + 1_000).toString(), gameId);
        }
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error({ err }, "Timeout worker poll error");
    } finally {
      this.polling = false;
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