/**
 * Matchmaking Service - Phase 8
 * Handles queue join/leave, match finding, and player pairing using Redis + Lua.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Redis } from "ioredis";
import { createLogger } from "../lib/logger.js";
import { RedisKeys, TIME_CONTROL_BUCKETS, type TimeControlBucket } from "../redis/keys.js";
import { getGameService } from "./gameService.js";
import { v4 as uuidv4 } from "uuid";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(dirname(__filename)); // src/

const logger = createLogger({ level: "info" });

// Load Lua script for atomic match pairing
const MATCH_PAIR_LUA = readFileSync(join(__dirname, "redis/lua/matchPair.lua"), "utf8");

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
  private readonly matchPairSha: string;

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
    this.matchPairSha = deps.redis.script("LOAD", MATCH_PAIR_LUA) as unknown as string;
  }

  /** Get bucket from time control */
  private getBucket(timeControl: string): TimeControlBucket {
    return timeControl as TimeControlBucket;
  }

  /** Get time control config from bucket */
  private getTimeControl(bucket: TimeControlBucket): { initialMs: number; incrementMs: number } {
    switch (bucket) {
      case "bullet":
        return { initialMs: 60_000, incrementMs: 0 }; // 1 min
      case "blitz":
        return { initialMs: 180_000, incrementMs: 2_000 }; // 3 min + 2s
      case "rapid":
        return { initialMs: 600_000, incrementMs: 5_000 }; // 10 min + 5s
    }
  }

  /** Get current rating window for a bucket */
  private getRatingWindow(bucket: TimeControlBucket): number {
    return this.ratingWindows[bucket].initial;
  }

  /** Get expanded rating window for a bucket */
  private getExpandedRatingWindow(bucket: TimeControlBucket): number {
    return this.ratingWindows[bucket].expanded;
  }

  /** Join matchmaking queue */
  async joinQueue(userId: string, username: string, timeControl: string): Promise<void> {
    const bucket = this.getBucket(timeControl);
    const waitingKey = RedisKeys.queue(bucket);
    const playersPrefix = RedisKeys.queue(bucket) + ":players:";

    // Get player's current rating for this bucket
    const rating = 1500; // Default
    // TODO: Fetch actual rating from Redis cache or DB
    // For now, use default - in production, load from rating service

    const now = Date.now();
    this.queueJoinTimes.set(`${bucket}:${userId}`, now);

    // Add to sorted set (score = rating)
    await this.redis.zadd(waitingKey, rating.toString(), userId);

    // Store player info in hash
    await this.redis.hset(playersPrefix + userId, {
      userId,
      username,
      rating: rating.toString(),
      queuedAt: now.toString(),
    });

    // Set TTL on player hash (5 minutes)
    await this.redis.expire(playersPrefix + userId, 300);

    logger.info({ userId, username, bucket, rating }, "Player joined queue");

    // Try immediate match
    await this.tryMatch(bucket);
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

    // Get rating range of candidates
    const candidates = await this.redis.zrange(waitingKey, 0, 99, "WITHSCORES");
    if (candidates.length < 4) return null; // Need at least 2 players with scores

    // Find min/max rating
    let minRating = Infinity;
    let maxRating = -Infinity;
    for (let i = 1; i < candidates.length; i += 2) {
      const ratingStr = candidates[i];
      if (ratingStr !== undefined) {
        const rating = parseInt(ratingStr, 10);
        minRating = Math.min(minRating, rating);
        maxRating = Math.max(maxRating, rating);
      }
    }

    // Call Lua script for atomic pairing
    const result = await this.redis.evalsha(
      this.matchPairSha,
      2,
      waitingKey,
      playersPrefix,
      window.toString(),
      minRating.toString(),
      maxRating.toString(),
    ) as [string, string, string, string, string, string] | null;

    if (!result) return null;

    const [whiteId, blackId, whiteRatingStr, blackRatingStr, whiteUsername, blackUsername] = result;
    const whiteRating = parseInt(whiteRatingStr, 10);
    const blackRating = parseInt(blackRatingStr, 10);

    // Clean up join times
    this.queueJoinTimes.delete(`${bucket}:${whiteId}`);
    this.queueJoinTimes.delete(`${bucket}:${blackId}`);

    // Create game
    const gameId = uuidv4();
    const timeControl = this.getTimeControl(bucket);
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
  notifyMatched(pair: MatchedPair): void {
    // This will be called by the WebSocket handler when players connect
    // For now, the match is created and players will receive queue.matched
    // when they join the game via game.join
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
          this.notifyMatched(pair);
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