import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { getTestDb, getTestApp } from "./setup.js";
import { users, games, moves } from "../../src/db/schema.js";
import { v4 as uuidv4 } from "uuid";

// Get app and db lazily to ensure setup has run
const getApp = () => getTestApp();
const getDb = () => getTestDb();

// Type definitions for test response bodies
interface GameResponse {
  id: string;
  whiteId: string;
  blackId: string;
  timeControl: { initialMs: number; incrementMs: number };
  status: string;
  result: string | null;
  resultReason: string | null;
  pgn: string | null;
  finalFen: string | null;
  startedAt: string;
  endedAt: string | null;
  moves: Array<{ ply: number; san: string; uci: string; timeSpentMs: number }>;
}

interface ErrorResponse {
  error: string;
}

describe("Games Routes - Integration", () => {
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
  });

  describe("GET /games/:id", () => {
    it("returns finished game with moves", async () => {
      const response = await request(getApp()).get(`/games/${testGameId}`);

      expect(response.status).toBe(200);
      const body = response.body as GameResponse;
      expect(body.id).toBe(testGameId);
      expect(body.whiteId).toBe(testUserId);
      expect(body.blackId).toBe(testUser2Id);
      expect(body.result).toBe("1-0");
      expect(body.resultReason).toBe("checkmate");
      expect(body.moves).toHaveLength(4);
      expect(body.moves[0]?.san).toBe("e4");
    });

    it("returns 404 for non-existent game", async () => {
      const response = await request(getApp()).get(`/games/${uuidv4()}`);
      expect(response.status).toBe(404);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("not_found");
    });

    it("returns 400 for invalid UUID", async () => {
      const response = await request(getApp()).get("/games/not-a-uuid");
      expect(response.status).toBe(400);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("validation_error");
    });

    it("returns 400 for active (non-finished) game", async () => {
      const activeGameId = uuidv4();
      await getDb().insert(games).values({
        id: activeGameId,
        whiteId: testUserId,
        blackId: testUser2Id,
        timeControl: { initialMs: 600000, incrementMs: 0 },
        status: "active",
        startedAt: new Date(),
      });

      const response = await request(getApp()).get(`/games/${activeGameId}`);
      expect(response.status).toBe(400);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("invalid_state");
    });
  });

  describe("GET /games/:id/pgn", () => {
    it("returns PGN file for finished game", async () => {
      const response = await request(getApp()).get(`/games/${testGameId}/pgn`);

      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toContain("application/x-chess-pgn");
      expect(response.headers["content-disposition"]).toContain(`game-${testGameId}.pgn`);
      expect(response.text).toContain("[Event \"Test\"]");
      expect(response.text).toContain("1. e4 e5");
    });

    it("returns 404 for non-existent game", async () => {
      const response = await request(getApp()).get(`/games/${uuidv4()}/pgn`);
      expect(response.status).toBe(404);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("not_found");
    });

    it("returns 400 for active (non-finished) game", async () => {
      const activeGameId = uuidv4();
      await getDb().insert(games).values({
        id: activeGameId,
        whiteId: testUserId,
        blackId: testUser2Id,
        timeControl: { initialMs: 600000, incrementMs: 0 },
        status: "active",
        startedAt: new Date(),
      });

      const response = await request(getApp()).get(`/games/${activeGameId}/pgn`);
      expect(response.status).toBe(400);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("invalid_state");
    });

    it("returns 404 for finished game without PGN", async () => {
      const noPgnGameId = uuidv4();
      await getDb().insert(games).values({
        id: noPgnGameId,
        whiteId: testUserId,
        blackId: testUser2Id,
        timeControl: { initialMs: 600000, incrementMs: 0 },
        status: "finished",
        result: "1/2-1/2",
        resultReason: "agreement",
        pgn: null,
        finalFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        startedAt: new Date("2024-01-01T10:00:00Z"),
        endedAt: new Date("2024-01-01T10:10:00Z"),
      });

      const response = await request(getApp()).get(`/games/${noPgnGameId}/pgn`);
      expect(response.status).toBe(404);
      const body = response.body as ErrorResponse;
      expect(body.error).toBe("not_found");
    });
  });
});