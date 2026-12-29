/**
 * Matchmaking Service - Phase 8
 * Handles queue join/leave, match finding, and player pairing using Redis + Lua.
 */
import type { Redis } from "ioredis";
import { AppError } from "../lib/errors.js";
import { createLogger } from "../lib/logger.js";
import { RedisKeys, TIME_CONTROL_BUCKETS, type TimeControlBucket } from "../redis/keys.js";
import { getGameService } from "./gameService.js";
import { getPubSub } from "../redis/pubsub.js";
import { runScript } from "../redis/scripts.js";
import { getRating } from "../db/repos/ratingRepo.js";
import type { ServerQueueMatchedMessage } from "../ws/protocol.js";
import { v4 as uuidv4 } from "uuid";

const logger = createLogger();

export interface MatchedPair {
  whiteId: string;
  whiteUsername: string;
  whiteRating: number;
  blackId: string;
  blackUsername: string;
  blackRating: number;
  gameId: string;
  timeControl: { initialMs: number; incrementMs: number };
}

export const TIME_CONTROLS: Record<TimeControlBucket, { initialMs: number; incrementMs: number }> = {
  bullet: { initialMs: 60_000, incrementMs: 0 }, // 1 min
  blitz: { initialMs: 180_000, incrementMs: 2_000 }, // 3 min + 2s
  rapid: { initialMs: 600_000, incrementMs: 5_000 }, // 10 min + 5s
};

interface QueuedPlayer {
  userId: string;
  username: string;
  rating: number;
  queuedAt: number;
}

export interface MatchmakingServiceDeps {
  redis: Redis;
}

export class MatchmakingService {
  private readonly redis: Redis;

  // Rating windows per bucket (initial, expanded after 30s)
  private readonly ratingWindows: Record<TimeControlBucket, { initial: number; expanded: number }> = {
    bullet: { initial: 100, expanded: 400 },
    blitz: { initial: 150, expanded: 500 },
    rapid: { initial: 200, expanded: 600 },
  };

  // Track queue join times for window expansion
  private readonly queueJoinTimes = new Map<string, number>();

  constructor(deps: MatchmakingServiceDeps) {
    this.redis = deps.redis;
  }

  /** Get bucket from time control */
  private getBucket(timeControl: string): TimeControlBucket {
    if (!(TIME_CONTROL_BUCKETS as readonly string[]).includes(timeControl)) {
      throw new Error(`Unknown time control: ${timeControl}`);
    }
    return timeControl as TimeControlBucket;
  }

  /** Get current rating window for a bucket */
  private getRatingWindow(bucket: TimeControlBucket): number {
    return this.ratingWindows[bucket].initial;
  }

  /** Get expanded rating window for a bucket */
  private getExpandedRatingWindow(bucket: TimeControlBucket): number {
    return this.ratingWindows[bucket].expanded;
  }

  /**
   * Join matchmaking queue. Refused during a live game, whose opponent would be
   * left waiting on a clock.
   */
  async joinQueue(userId: string, username: string, timeControl: string): Promise<void> {
    const bucket = this.getBucket(timeControl);
    if (await getGameService().isPlaying(userId)) {
      throw new AppError(409, "in_game", "Finish the game you're playing first.");
    }
    await this.leaveQueue(userId); // one search at a time, or both could find a game
    const waitingKey = RedisKeys.queue(bucket);
    const playersPrefix = RedisKeys.queue(bucket) + ":players:";

    // Get player's current rating for this bucket
    const stored = await getRating(userId, bucket).catch(() => null);
    const rating = stored?.rating ?? 1500;

    const now = Date.now();
    this.queueJoinTimes.set(`${bucket}:${userId}`, now);

    // Player hash first, then queue entry, in one round trip
    await this.redis
      .multi()
      .hset(playersPrefix + userId, {
        userId,
        username,
        rating: rating.toString(),
        queuedAt: now.toString(),
      })
      .expire(playersPrefix + userId, 300)
      .zadd(waitingKey, rating.toString(), userId)
      .exec();

    logger.info({ userId, username, bucket, rating }, "Player joined queue");

    // Try immediate match
    const pair = await this.tryMatch(bucket);
    if (pair) await this.notifyMatched(pair);
  }

  /** Leave matchmaking queue */
  async leaveQueue(userId: string): Promise<void> {
    for (const bucket of TIME_CONTROL_BUCKETS) {
      const waitingKey = RedisKeys.queue(bucket);
      const playersPrefix = RedisKeys.queue(bucket) + ":players:";

      const wasInQueue = await this.redis.zrem(waitingKey, userId);
      if (wasInQueue > 0) {
        await this.redis.del(playersPrefix + userId);
        this.queueJoinTimes.delete(`${bucket}:${userId}`);
        logger.info({ userId, bucket }, "Player left queue");
        break;
      }
    }
  }

  /** Try to find a match for a bucket */
  private async tryMatch(bucket: TimeControlBucket): Promise<MatchedPair | null> {
    const waitingKey = RedisKeys.queue(bucket);
    const playersPrefix = RedisKeys.queue(bucket) + ":players:";

    // Check if we have at least 2 players
    const count = await this.redis.zcard(waitingKey);
    if (count < 2) return null;

    // Determine rating window based on oldest player's wait time
    const oldestEntry = await this.redis.zrange(waitingKey, 0, 0, "WITHSCORES");
    let window = this.getRatingWindow(bucket);

    if (oldestEntry.length >= 2) {
      const oldestUserId = oldestEntry[0];
      const queuedAt = this.queueJoinTimes.get(`${bucket}:${oldestUserId}`);
      if (queuedAt && Date.now() - queuedAt > 30_000) {
        window = this.getExpandedRatingWindow(bucket);
      }
    }

    // Atomic pairing (the Lua script scans the whole bucket)
    const result = await runScript<[string, string, string, string, string, string] | null>(
      this.redis,
      "matchPair",
      [waitingKey, playersPrefix],
      [window, "-inf", "+inf"],
    );

    if (!result) return null;

    const [whiteId, blackId, whiteRatingStr, blackRatingStr, whiteUsername, blackUsername] = result;
    const whiteRating = parseInt(whiteRatingStr, 10);
    const blackRating = parseInt(blackRatingStr, 10);

    // Clean up join times
    this.queueJoinTimes.delete(`${bucket}:${whiteId}`);
    this.queueJoinTimes.delete(`${bucket}:${blackId}`);

    // Create game
    const gameId = uuidv4();
    const timeControl = TIME_CONTROLS[bucket];
    const gameService = getGameService();

    // Randomly assign colors
    const whiteFirst = Math.random() < 0.5;

    const matchedPair: MatchedPair = {
      whiteId: whiteFirst ? whiteId : blackId,
      whiteUsername: whiteFirst ? whiteUsername : blackUsername,
      whiteRating: whiteFirst ? whiteRating : blackRating,
      blackId: whiteFirst ? blackId : whiteId,
      blackUsername: whiteFirst ? blackUsername : whiteUsername,
      blackRating: whiteFirst ? blackRating : whiteRating,
      gameId,
      timeControl,
    };

    // Create game (will be started when both players join)
    await gameService.createGame(
      matchedPair.gameId,
      { id: matchedPair.whiteId, username: matchedPair.whiteUsername },
      { id: matchedPair.blackId, username: matchedPair.blackUsername },
      matchedPair.timeControl,
    );

    logger.info(
      { gameId: matchedPair.gameId, whiteId: matchedPair.whiteId, blackId: matchedPair.blackId, bucket },
      "Match found",
    );

    return matchedPair;
  }

  /** Notify matched players */
  async notifyMatched(pair: MatchedPair): Promise<void> {
    const pubsub = getPubSub();
    const forWhite: ServerQueueMatchedMessage = {
      type: "queue.matched",
      gameId: pair.gameId,
      color: "w",
      opponent: { id: pair.blackId, username: pair.blackUsername, rating: pair.blackRating },
      timeControl: pair.timeControl,
    };
    const forBlack: ServerQueueMatchedMessage = {
      type: "queue.matched",
      gameId: pair.gameId,
      color: "b",
      opponent: { id: pair.whiteId, username: pair.whiteUsername, rating: pair.whiteRating },
      timeControl: pair.timeControl,
    };
    await Promise.all([
      pubsub.publishToUser(pair.whiteId, forWhite),
      pubsub.publishToUser(pair.blackId, forBlack),
    ]);
    logger.debug({ gameId: pair.gameId }, "Match notified");
  }

  /** Background tick - called by matchmaker worker */
  async tick(): Promise<void> {
    for (const bucket of TIME_CONTROL_BUCKETS) {
      try {
        // Try multiple matches per tick
        for (let i = 0; i < 10; i++) {
          const pair = await this.tryMatch(bucket);
          if (!pair) break;
          await this.notifyMatched(pair);
        }
      } catch (error) {
        logger.error({ bucket, err: error }, "Matchmaking tick error");
      }
    }
  }

  /** Get queue status for debugging */
  async getQueueStatus(bucket: TimeControlBucket): Promise<{ count: number; players: QueuedPlayer[] }> {
    const waitingKey = RedisKeys.queue(bucket);
    const playersPrefix = RedisKeys.queue(bucket) + ":players:";

    const count = await this.redis.zcard(waitingKey);
    const playerIds = await this.redis.zrange(waitingKey, 0, 49);

    const players: QueuedPlayer[] = [];
    for (const userId of playerIds) {
      const data = await this.redis.hgetall(playersPrefix + userId);
      if (Object.keys(data).length > 0) {
        players.push({
          userId: data.userId ?? userId,
          username: data.username ?? "unknown",
          rating: parseInt(data.rating ?? "1500", 10),
          queuedAt: parseInt(data.queuedAt ?? "0", 10),
        });
      }
    }

    return { count, players };
  }
}

// Singleton instance
let matchmakingServiceInstance: MatchmakingService | null = null;

export function createMatchmakingService(deps: MatchmakingServiceDeps): MatchmakingService {
  if (!matchmakingServiceInstance) {
    matchmakingServiceInstance = new MatchmakingService(deps);
  }
  return matchmakingServiceInstance;
}

export function getMatchmakingService(): MatchmakingService {
  if (!matchmakingServiceInstance) {
    throw new Error("MatchmakingService not initialized");
  }
  return matchmakingServiceInstance;
}

// Export for handlers
export const matchmakingService = {
  joinQueue: (userId: string, username: string, timeControl: string) =>
    getMatchmakingService().joinQueue(userId, username, timeControl),
  leaveQueue: (userId: string) => getMatchmakingService().leaveQueue(userId),
  tick: () => getMatchmakingService().tick(),
  getQueueStatus: (bucket: TimeControlBucket) => getMatchmakingService().getQueueStatus(bucket),
};