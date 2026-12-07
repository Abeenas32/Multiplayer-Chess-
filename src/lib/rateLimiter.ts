/**
 * Redis-backed distributed token bucket rate limiter.
 * Replaces in-memory rate limiters for horizontal scaling.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";
import { createLogger } from "./logger.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(dirname(__filename)); // src/

function dirname(path: string): string {
  return path.split("/").slice(0, -1).join("/");
}

const logger = createLogger({ level: "info" });

export interface RateLimitConfig {
  /** Maximum tokens in bucket */
  capacity: number;
  /** Tokens added per second */
  refillRatePerSec: number;
  /** Key prefix for Redis (e.g., "ws:global", "http:login") */
  keyPrefix: string;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export class RateLimiter {
  private readonly redis: Redis;
  private readonly rateLimitSha: string;

  constructor(redis: Redis) {
    this.redis = redis;
    const luaScript = readFileSync(join(__dirname, "redis/lua/rateLimit.lua"), "utf8");
    this.rateLimitSha = this.redis.script("LOAD", luaScript) as unknown as string;
  }

  /**
   * Consume tokens from the rate limit bucket.
   * @param identifier Unique identifier (e.g., "user:123", "ip:1.2.3.4")
   * @param config Rate limit configuration
   * @param cost Number of tokens to consume (default: 1)
   * @returns RateLimitResult with allowed, remaining, retryAfterMs
   */
  async consume(identifier: string, config: RateLimitConfig, cost = 1): Promise<RateLimitResult> {
    const key = `ratelimit:${config.keyPrefix}:${identifier}`;
    const nowMs = Date.now();
    const refillRatePerMs = config.refillRatePerSec / 1000;

    try {
      const result = await this.redis.evalsha(
        this.rateLimitSha,
        1,
        key,
        config.capacity.toString(),
        refillRatePerMs.toString(),
        cost.toString(),
        nowMs.toString()
      ) as [number, number, number];

      const [allowed, remaining, retryAfterMs] = result;
      return {
        allowed: allowed === 1,
        remaining: Math.max(0, remaining),
        retryAfterMs,
      };
    } catch (error) {
      logger.error({ identifier, config, err: error }, "Rate limiter error");
      // Fail open - allow request if Redis is unavailable
      return { allowed: true, remaining: config.capacity, retryAfterMs: 0 };
    }
  }

  /**
   * Check current rate limit state without consuming tokens.
   */
  async peek(identifier: string, config: RateLimitConfig): Promise<RateLimitResult> {
    const key = `ratelimit:${config.keyPrefix}:${identifier}`;
    const nowMs = Date.now();
    const refillRatePerMs = config.refillRatePerSec / 1000;

    try {
      const bucket = await this.redis.hmget(key, 'tokens', 'lastRefill');
      let tokens = bucket[0] ? parseFloat(bucket[0]) : config.capacity;
      const lastRefill = bucket[1] ? parseInt(bucket[1], 10) : nowMs;

      // Refill based on elapsed time
      const elapsed = nowMs - lastRefill;
      const newTokens = tokens + (elapsed * refillRatePerMs);
      tokens = Math.min(config.capacity, newTokens);

      return {
        allowed: tokens >= 1,
        remaining: Math.floor(Math.max(0, tokens)),
        retryAfterMs: tokens >= 1 ? 0 : Math.ceil((1 - tokens) / refillRatePerMs),
      };
    } catch (error) {
      logger.error({ identifier, config, err: error }, "Rate limiter peek error");
      return { allowed: true, remaining: config.capacity, retryAfterMs: 0 };
    }
  }

  /**
   * Reset a specific rate limit key (admin/debug).
   */
  async reset(identifier: string, config: RateLimitConfig): Promise<void> {
    const key = `ratelimit:${config.keyPrefix}:${identifier}`;
    await this.redis.del(key);
  }

  /**
   * Get current bucket state for debugging.
   */
  async getBucketState(identifier: string, config: RateLimitConfig): Promise<{ tokens: number; lastRefill: number } | null> {
    const key = `ratelimit:${config.keyPrefix}:${identifier}`;
    const bucket = await this.redis.hmget(key, 'tokens', 'lastRefill');
    if (!bucket[0] || !bucket[1]) return null;
    return {
      tokens: parseFloat(bucket[0]),
      lastRefill: parseInt(bucket[1], 10),
    };
  }
}

// ============ Pre-configured Limiters ============

/** WebSocket global: 50 req per 10s (5/sec) */
export const wsGlobalLimiter: RateLimitConfig = {
  capacity: 50,
  refillRatePerSec: 5,
  keyPrefix: "ws:global",
};

/** WebSocket per-action limits */
export const wsActionLimiters: Record<string, RateLimitConfig> = {
  "queue.join": { capacity: 5, refillRatePerSec: 5/60, keyPrefix: "ws:queue.join" },       // 5/min
  "queue.leave": { capacity: 10, refillRatePerSec: 10/60, keyPrefix: "ws:queue.leave" },     // 10/min
  "game.join": { capacity: 10, refillRatePerSec: 10/60, keyPrefix: "ws:game.join" },         // 10/min
  "game.move": { capacity: 60, refillRatePerSec: 1, keyPrefix: "ws:game.move" },             // 60/min (1/sec)
  "game.resign": { capacity: 5, refillRatePerSec: 5/60, keyPrefix: "ws:game.resign" },       // 5/min
  "game.draw.offer": { capacity: 10, refillRatePerSec: 10/60, keyPrefix: "ws:game.draw.offer" },
  "game.draw.accept": { capacity: 10, refillRatePerSec: 10/60, keyPrefix: "ws:game.draw.accept" },
  "game.draw.decline": { capacity: 10, refillRatePerSec: 10/60, keyPrefix: "ws:game.draw.decline" },
  "ping": { capacity: 30, refillRatePerSec: 30/60, keyPrefix: "ws:ping" },                   // 30/min
};

/** HTTP auth endpoints: 5 req per 15 min */
export const httpLoginLimiter: RateLimitConfig = {
  capacity: 5,
  refillRatePerSec: 5 / (15 * 60),
  keyPrefix: "http:login",
};

export const httpRegisterLimiter: RateLimitConfig = {
  capacity: 5,
  refillRatePerSec: 5 / (15 * 60),
  keyPrefix: "http:register",
};

export const httpRefreshLimiter: RateLimitConfig = {
  capacity: 20,
  refillRatePerSec: 20 / (15 * 60),
  keyPrefix: "http:refresh",
};

/** HTTP general: 100 req per 15 min */
export const httpGeneralLimiter: RateLimitConfig = {
  capacity: 100,
  refillRatePerSec: 100 / (15 * 60),
  keyPrefix: "http:general",
};

// Singleton instance
let rateLimiterInstance: RateLimiter | null = null;

export function createRateLimiter(redis: Redis): RateLimiter {
  if (!rateLimiterInstance) {
    rateLimiterInstance = new RateLimiter(redis);
  }
  return rateLimiterInstance;
}

export function getRateLimiter(): RateLimiter {
  if (!rateLimiterInstance) {
    throw new Error("RateLimiter not initialized");
  }
  return rateLimiterInstance;
}