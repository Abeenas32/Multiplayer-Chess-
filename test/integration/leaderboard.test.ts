import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import { RedisKeys } from "../../src/redis/keys.js";
import { getTestDb, getTestApp, getTestRedis } from "./setup.js";
import { users, ratings, timeControlBucket } from "../../src/db/schema.js";
import { v4 as uuidv4 } from "uuid";

// Get app and db lazily to ensure setup has run
const getApp = () => getTestApp();
const getDb = () => getTestDb();

type Bucket = (typeof timeControlBucket.enumValues)[number];

interface LeaderboardResponse {
  bucket: string;
  leaderboard: Array<{
    userId: string;
    username: string;
    rating: number;
    deviation: number;
    volatility: number;
    gamesPlayed: number;
    timeControlBucket: string;
  }>;
}

interface ErrorResponse {
  error: string;
}

describe("Leaderboard Routes - Integration", () => {
  beforeEach(async () => {
    await getTestRedis().del(timeControlBucket.enumValues.map(RedisKeys.leaderboard));
    // Create test users with ratings
    const userId1 = uuidv4();
    const userId2 = uuidv4();
    const userId3 = uuidv4();
    const userId4 = uuidv4();
    const userId5 = uuidv4();
    const userIds = [userId1, userId2, userId3, userId4, userId5];

    await getDb().insert(users).values(
      userIds.map((id, i) => ({ id, username: `player${i + 1}`, passwordHash: `hash${i + 1}` })),
    );

    // Add ratings for blitz bucket
    const ratingValues = [
      { userId: userId1, timeControlBucket: "blitz" as Bucket, rating: 2000, deviation: 100, volatility: 30, gamesPlayed: 50 },
      { userId: userId2, timeControlBucket: "blitz" as Bucket, rating: 1900, deviation: 120, volatility: 35, gamesPlayed: 40 },
      { userId: userId3, timeControlBucket: "blitz" as Bucket, rating: 1800, deviation: 150, volatility: 40, gamesPlayed: 30 },
      { userId: userId4, timeControlBucket: "blitz" as Bucket, rating: 1700, deviation: 180, volatility: 45, gamesPlayed: 20 },
      { userId: userId5, timeControlBucket: "blitz" as Bucket, rating: 1600, deviation: 200, volatility: 50, gamesPlayed: 10 },
      // Add some ratings for other buckets
      { userId: userId1, timeControlBucket: "rapid" as Bucket, rating: 2100, deviation: 90, volatility: 25, gamesPlayed: 60 },
      { userId: userId2, timeControlBucket: "bullet" as Bucket, rating: 1950, deviation: 110, volatility: 32, gamesPlayed: 45 },
    ];
    await getDb().insert(ratings).values(ratingValues);
  });

  describe("GET /leaderboard", () => {
    const top = async (): Promise<number | undefined> => {
      const response = await request(getApp()).get("/leaderboard?bucket=blitz");
      return (response.body as LeaderboardResponse).leaderboard[0]?.rating;
    };
    const change = () => getDb().update(ratings).set({ rating: 2500 });

    it("keeps the answer for 30 seconds instead of asking the database again", async () => {
      expect(await top()).toBe(2000);
      await change();
      expect(await top()).toBe(2000);
      expect(await getTestRedis().ttl(RedisKeys.leaderboard("blitz"))).toBeGreaterThan(25);
      await getTestRedis().del(RedisKeys.leaderboard("blitz")); // as if 30 seconds had passed
      expect(await top()).toBe(2500);
    });

    it("still answers when Redis is down", async () => {
      vi.spyOn(getTestRedis(), "get").mockRejectedValue(new Error("down"));
      vi.spyOn(getTestRedis(), "set").mockRejectedValue(new Error("down"));
      expect(await top()).toBe(2000);
      vi.restoreAllMocks();
    });

    it("returns top players for blitz bucket ordered by rating", async () => {
      const response = await request(getApp()).get("/leaderboard?bucket=blitz");

      expect(response.status).toBe(200);
      const body = response.body as LeaderboardResponse;
      expect(body.bucket).toBe("blitz");
      expect(body.leaderboard).toHaveLength(5);
      expect(body.leaderboard[0]!.username).toBe("player1");
      expect(body.leaderboard[0]!.rating).toBe(2000);
      expect(body.leaderboard[1]!.username).toBe("player2");
      expect(body.leaderboard[1]!.rating).toBe(1900);
      expect(body.leaderboard[4]!.username).toBe("player5");
      expect(body.leaderboard[4]!.rating).toBe(1600);
    });

    it("returns top players for rapid bucket", async () => {
      const response = await request(getApp()).get("/leaderboard?bucket=rapid");

      expect(response.status).toBe(200);
      const body = response.body as LeaderboardResponse;
      expect(body.bucket).toBe("rapid");
      expect(body.leaderboard).toHaveLength(1);
      expect(body.leaderboard[0]!.username).toBe("player1");
      expect(body.leaderboard[0]!.rating).toBe(2100);
    });

    it("returns top players for bullet bucket", async () => {
      const response = await request(getApp()).get("/leaderboard?bucket=bullet");

      expect(response.status).toBe(200);
      const body = response.body as LeaderboardResponse;
      expect(body.bucket).toBe("bullet");
      expect(body.leaderboard).toHaveLength(1);
      expect(body.leaderboard[0]!.username).toBe("player2");
      expect(body.leaderboard[0]!.rating).toBe(1950);
    });

    it("returns 400 for invalid bucket", async () => {
      const response = await request(getApp()).get("/leaderboard?bucket=invalid");
      expect(response.status).toBe(400);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("validation_error");
    });

    it("returns 400 for missing bucket parameter", async () => {
      const response = await request(getApp()).get("/leaderboard");
      expect(response.status).toBe(400);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("validation_error");
    });

    it("includes all rating fields in response", async () => {
      const response = await request(getApp()).get("/leaderboard?bucket=blitz");

      expect(response.status).toBe(200);
      const body = response.body as LeaderboardResponse;
      const entry = body.leaderboard[0]!;
      expect(entry).toHaveProperty("userId");
      expect(entry).toHaveProperty("username");
      expect(entry).toHaveProperty("rating");
      expect(entry).toHaveProperty("deviation");
      expect(entry).toHaveProperty("volatility");
      expect(entry).toHaveProperty("gamesPlayed");
      expect(entry).toHaveProperty("timeControlBucket");
    });
  });
});