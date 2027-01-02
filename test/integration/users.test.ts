import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import { getTestDb, getTestApp } from "./setup.js";
import { getPool } from "../../src/db/client.js";
import { users, games, moves, ratings, ratingHistory } from "../../src/db/schema.js";
import { v4 as uuidv4 } from "uuid";

// Get app and db lazily to ensure setup has run
const getApp = () => getTestApp();
const getDb = () => getTestDb();

interface UserResponse {
  id: string;
  username: string;
  ratings: {
    blitz: { rating: number; deviation: number; volatility: number; gamesPlayed: number } | null;
    rapid: { rating: number; deviation: number; volatility: number; gamesPlayed: number } | null;
    bullet: { rating: number; deviation: number; volatility: number; gamesPlayed: number } | null;
  };
  ratingHistory: Array<{
    gameId: string;
    before: { rating: number; deviation: number; volatility: number };
    after: { rating: number; deviation: number; volatility: number };
  }>;
}

interface GamesResponse {
  games: Array<{
    id: string;
    moveCount: number;
  }>;
  nextCursor?: string;
}

interface ErrorResponse {
  error: string;
}

/** How many queries a request makes. */
async function queriesFor(path: string): Promise<number> {
  const query = vi.spyOn(getPool(), "query");
  await request(getApp()).get(path);
  const { length } = query.mock.calls;
  query.mockRestore();
  return length;
}

describe("Users Routes - Integration", () => {
  let testUserId: string;
  let testUser2Id: string;
  let testGameId: string;

  beforeEach(async () => {
    // Create test users
    const user1Id = uuidv4();
    const user2Id = uuidv4();
    await getDb().insert(users).values([
      { id: user1Id, username: "player1", passwordHash: "hash1" },
      { id: user2Id, username: "player2", passwordHash: "hash2" },
    ]);

    testUserId = user1Id;
    testUser2Id = user2Id;

    // Create a finished game
    testGameId = uuidv4();
    await getDb().insert(games).values({
      id: testGameId,
      whiteId: testUserId,
      blackId: testUser2Id,
      timeControl: { initialMs: 600000, incrementMs: 0 },
      status: "finished",
      result: "1-0",
      resultReason: "checkmate",
      pgn: "[Event \"Test\"]\n[White \"player1\"]\n[Black \"player2\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 Bc5 5. Nxf7 Bxf2+ 6. Kxf2 Nxe4+ 7. Ke3 Qh4 8. g3 Qxg3 9. hxg3 Nxg3# 0-1",
      finalFen: "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 1",
      startedAt: new Date("2024-01-01T10:00:00Z"),
      endedAt: new Date("2024-01-01T10:10:00Z"),
    });

    // Add moves
    await getDb().insert(moves).values([
      { gameId: testGameId, ply: 1, san: "e4", uci: "e2e4", timeSpentMs: 1000 },
      { gameId: testGameId, ply: 2, san: "e5", uci: "e7e5", timeSpentMs: 1200 },
      { gameId: testGameId, ply: 3, san: "Nf3", uci: "g1f3", timeSpentMs: 800 },
      { gameId: testGameId, ply: 4, san: "Nc6", uci: "b8c6", timeSpentMs: 900 },
    ]);

    // Add ratings
    await getDb().insert(ratings).values([
      { userId: testUserId, timeControlBucket: "blitz", rating: 1600, deviation: 200, volatility: 50, gamesPlayed: 10 },
      { userId: testUserId, timeControlBucket: "rapid", rating: 1700, deviation: 180, volatility: 45, gamesPlayed: 15 },
      { userId: testUser2Id, timeControlBucket: "blitz", rating: 1400, deviation: 250, volatility: 55, gamesPlayed: 5 },
    ]);

    // Add rating history
    await getDb().insert(ratingHistory).values({
      userId: testUserId,
      gameId: testGameId,
      before: { rating: 1500, deviation: 350, volatility: 60 },
      after: { rating: 1600, deviation: 200, volatility: 50 },
    });
  });

  describe("GET /users/:id", () => {
    it("returns user profile with ratings and history", async () => {
      const response = await request(getApp()).get(`/users/${testUserId}`);

      expect(response.status).toBe(200);
      const body = response.body as UserResponse;
      expect(body.id).toBe(testUserId);
      expect(body.username).toBe("player1");
      expect(body.ratings.blitz).toEqual(
        expect.objectContaining({ rating: 1600, deviation: 200, volatility: 50, gamesPlayed: 10 }),
      );
      expect(body.ratings.rapid).toEqual(
        expect.objectContaining({ rating: 1700, deviation: 180, volatility: 45, gamesPlayed: 15 }),
      );
      expect(body.ratings.bullet).toBeNull();
      expect(body.ratingHistory).toHaveLength(1);
      expect(body.ratingHistory[0]).toEqual(
        expect.objectContaining({
          gameId: testGameId,
          before: { rating: 1500, deviation: 350, volatility: 60 },
          after: { rating: 1600, deviation: 200, volatility: 50 },
        }),
      );
    });

    it("reads all three ratings in one query", async () => {
      expect(await queriesFor(`/users/${testUserId}`)).toBe(3);
    });

    it("returns 404 for non-existent user", async () => {
      const response = await request(getApp()).get(`/users/${uuidv4()}`);
      expect(response.status).toBe(404);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("not_found");
    });

    it("returns 400 for invalid UUID", async () => {
      const response = await request(getApp()).get("/users/not-a-uuid");
      expect(response.status).toBe(400);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("validation_error");
    });
  });

  describe("GET /users/:id/games", () => {
    it("returns games with how many moves each had, but not the moves", async () => {
      const response = await request(getApp()).get(`/users/${testUserId}/games`);

      expect(response.status).toBe(200);
      const body = response.body as GamesResponse;
      expect(body.games).toHaveLength(1);
      expect(body.games[0]!.id).toBe(testGameId);
      expect(body.games[0]!.moveCount).toBe(4);
      expect(body.games[0]).not.toHaveProperty("moves");
    });

    it("makes as many queries for a long list as for a short one", async () => {
      const copy = (i: number) => ({
        id: uuidv4(),
        whiteId: testUserId,
        blackId: testUser2Id,
        timeControl: { initialMs: 600000, incrementMs: 0 },
        status: "finished" as const,
        startedAt: new Date(Date.UTC(2024, 0, 2, i)),
        endedAt: new Date(Date.UTC(2024, 0, 2, i)),
      });
      await getDb().insert(games).values(Array.from({ length: 10 }, (_, i) => copy(i)));
      expect(await queriesFor(`/users/${testUserId}/games`)).toBe(2);
      const response = await request(getApp()).get(`/users/${testUserId}/games`);
      const list = (response.body as GamesResponse).games;
      expect(list.map(({ moveCount }) => moveCount)).toEqual([...Array<number>(10).fill(0), 4]);
    });

    it("supports cursor-based pagination", async () => {
      // Create more games to test pagination
      for (let i = 0; i < 5; i++) {
        const gameId = uuidv4();
        await getDb().insert(games).values({
          id: gameId,
          whiteId: testUserId,
          blackId: testUser2Id,
          timeControl: { initialMs: 600000, incrementMs: 0 },
          status: "finished",
          result: "1/2-1/2",
          resultReason: "agreement",
          pgn: "1. e4 e5 1/2-1/2",
          finalFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
          startedAt: new Date(`2024-01-01T1${i}:00:00Z`),
          endedAt: new Date(`2024-01-01T1${i}:10:00Z`),
        });
      }

      const response = await request(getApp()).get(`/users/${testUserId}/games?limit=3`);
      expect(response.status).toBe(200);
      const body = response.body as GamesResponse;
      expect(body.games).toHaveLength(3);
      expect(body.nextCursor).toBeDefined();
    });

    it("returns 404 for non-existent user", async () => {
      const response = await request(getApp()).get(`/users/${uuidv4()}/games`);
      expect(response.status).toBe(404);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("not_found");
    });

    it("returns 400 for invalid limit", async () => {
      const response = await request(getApp()).get(`/users/${testUserId}/games?limit=200`);
      expect(response.status).toBe(400);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("validation_error");
    });
  });
});